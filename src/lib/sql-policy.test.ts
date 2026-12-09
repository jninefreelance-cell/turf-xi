import { describe, expect, it } from 'vitest';
import migration from '../../supabase/migrations/0001_init.sql?raw';
import adapterSource from './db/supabase.ts?raw';

/**
 * Static regression suite for the database migration.
 *
 * The SQL is never executed here: these tests read the migration source and
 * assert the security and workflow properties the app depends on. Runtime
 * behaviour still has to be proven against a real Supabase database.
 */
const sql: string = migration;

const LOCK = "hashtext('turfxi:week:' || ";

function indexOfOrFail(haystack: string, needle: string): number {
  const at = haystack.indexOf(needle);
  if (at < 0) throw new Error(`Expected to find: ${needle}`);
  return at;
}

/** Body of `create or replace function public.<name>(...)` up to its `$$;`. */
function fn(name: string): string {
  const marker = `create or replace function public.${name}(`;
  const start = indexOfOrFail(sql, marker);
  const end = indexOfOrFail(sql.slice(start), '\n$$;');
  return sql.slice(start, start + end);
}

/** A single `create policy` block (blocks are separated by a blank line). */
function policy(name: string): string {
  const marker = `create policy ${name} on public.`;
  const start = indexOfOrFail(sql, marker);
  const rest = sql.slice(start);
  const end = rest.indexOf('\n\n');
  return end < 0 ? rest : rest.slice(0, end);
}

/** A `create table if not exists public.<name>` block. */
function table(name: string): string {
  const marker = `create table if not exists public.${name} (`;
  const start = indexOfOrFail(sql, marker);
  const end = indexOfOrFail(sql.slice(start), '\n);');
  return sql.slice(start, start + end);
}

const WORKFLOW_FUNCTIONS = [
  'assign_captains',
  'clear_captains',
  'freeze_week',
  'save_match_result',
] as const;

const GUARD_TRIGGERS = [
  'guard_profile_write',
  'guard_player_update',
  'guard_player_delete',
  'guard_team_row',
  'guard_team_member_write',
  'guard_availability_write',
  'guard_week_update',
  'guard_match_write',
  'guard_group_delete',
  'guard_invitation_write',
  'handle_new_user',
] as const;

const APP_TABLES = [
  'profiles',
  'groups',
  'players',
  'invitations',
  'weeks',
  'availability',
  'teams',
  'team_members',
  'matches',
] as const;

describe('schema integrity', () => {
  it('creates every table the app adapter reads', () => {
    for (const name of APP_TABLES) {
      expect(table(name)).toContain(`create table if not exists public.${name} (`);
    }
  });

  it('enables row level security on every application table', () => {
    for (const name of APP_TABLES) {
      expect(sql).toContain(`alter table public.${name} enable row level security;`);
    }
  });

  it('keeps one availability row per player and week', () => {
    expect(table('availability')).toContain('unique (week_id, player_id)');
  });

  it('restricts availability values to in, out and maybe', () => {
    expect(table('availability')).toContain("check (status in ('in', 'out', 'maybe'))");
  });

  it('allows a single membership per user and one group per user', () => {
    expect(sql).toContain('create unique index if not exists players_group_user_idx');
    expect(sql).toContain('create unique index if not exists players_one_group_per_user_idx');
    expect(sql).toContain('on public.players (user_id)\n  where user_id is not null;');
  });

  it('allows one match per week so confirmation cannot duplicate it', () => {
    expect(table('matches')).toContain('unique (week_id)');
  });

  it('requires two different teams on a match', () => {
    expect(table('matches')).toContain('check (team_a_id <> team_b_id)');
  });

  it('restricts roles and week status to the known values', () => {
    expect(table('players')).toContain("check (role in ('admin', 'captain', 'player', 'scorer'))");
    expect(table('weeks')).toContain(
      "check (status in ('poll_open', 'captains_set', 'frozen', 'completed'))",
    );
  });

  it('never lets an invitation grant admin', () => {
    expect(table('invitations')).toContain("check (role in ('captain', 'player', 'scorer'))");
  });

  it('keeps history: match teams are not cascade-deleted', () => {
    expect(table('matches')).toContain(
      'team_a_id uuid not null references public.teams (id),\n  team_b_id uuid not null references public.teams (id),',
    );
    expect(table('matches')).not.toContain('references public.teams (id) on delete');
  });

  it('indexes the columns the adapter filters on', () => {
    for (const index of [
      'players_group_idx',
      'players_user_idx',
      'invitations_group_idx',
      'weeks_group_idx',
      'availability_week_idx',
      'availability_player_idx',
      'teams_week_idx',
      'team_members_team_idx',
      'team_members_player_idx',
      'matches_group_idx',
      'matches_week_idx',
    ]) {
      expect(sql).toContain(`create index if not exists ${index}`);
    }
  });
});

describe('privilege hardening', () => {
  it('revokes all table access from anon', () => {
    expect(sql).toContain('revoke all on all tables in schema public from anon;');
    expect(sql).toContain('revoke all on all sequences in schema public from anon;');
  });

  it('resets and re-grants only the verbs the app uses for authenticated', () => {
    expect(sql).toContain('revoke all on all tables in schema public from authenticated;');
    expect(sql).toContain('grant select, insert, update on public.profiles to authenticated;');
    expect(sql).toContain('grant select on public.groups to authenticated;');
    expect(sql).toContain('grant select on public.players to authenticated;');
    expect(sql).toContain('grant select on public.invitations to authenticated;');
    expect(sql).toContain('grant select on public.availability to authenticated;');
    expect(sql).toContain('grant select on public.weeks to authenticated;');
    // Only profiles are writable by clients; every other table is RPC-only.
    for (const table of [
      'groups',
      'players',
      'invitations',
      'weeks',
      'availability',
      'teams',
      'team_members',
      'matches',
    ]) {
      expect(sql, `${table} must not be writable by clients`).not.toMatch(
        new RegExp(`grant [a-z, ]*(insert|update|delete)[a-z, ]* on public\\.${table} to`),
      );
    }
  });

  it('keeps every workflow RPC away from public and anon', () => {
    for (const name of WORKFLOW_FUNCTIONS) {
      expect(sql).toContain(`revoke all on function public.${name}`);
    }
    expect(sql).toContain('revoke all on function public.assign_captains(uuid, uuid[]) from public, anon;');
    expect(sql).toContain('revoke all on function public.clear_captains(uuid) from public, anon;');
    expect(sql).toContain('revoke all on function public.freeze_week(uuid) from public, anon;');
    expect(sql).toContain(
      'revoke all on function public.save_match_result(uuid, jsonb) from public, anon;',
    );
  });

  it('revokes helper and trigger functions from anonymous callers', () => {
    expect(sql).toContain(
      'revoke all on function public.count_available_players(uuid) from public, anon;',
    );
    expect(sql).toContain('grant execute on function public.count_available_players(uuid) to authenticated;');
    for (const name of GUARD_TRIGGERS) {
      expect(sql).toContain(`revoke all on function public.${name}() from public, anon, authenticated;`);
    }
  });

  it('pins search_path on every security definer function', () => {
    const definers = sql.match(/security definer/g) ?? [];
    const pinned = sql.match(/security definer\nset search_path = public, pg_temp/g) ?? [];
    expect(definers.length).toBeGreaterThan(20);
    expect(pinned.length).toBe(definers.length);
  });
});

describe('week workflow lock ordering', () => {
  it('uses the identical advisory lock expression in every week function', () => {
    for (const name of ['assign_captains', 'clear_captains', 'freeze_week']) {
      const body = fn(name);
      expect(body).toContain(`${LOCK}p_week_id::text));`);
    }
    expect(fn('save_match_result')).toContain(`${LOCK}v_match.week_id::text));`);
    // No second, different week lock expression anywhere. Groups and accounts
    // have their own keys, taken before any week gate.
    const locks = sql.match(/hashtext\('turfxi:[a-z]+:'/g) ?? [];
    expect(new Set(locks)).toEqual(
      new Set([
        "hashtext('turfxi:week:'",
        "hashtext('turfxi:invite:'",
        "hashtext('turfxi:open:'",
        "hashtext('turfxi:group:'",
        "hashtext('turfxi:user:'",
      ]),
    );
  });

  it('acquires the lock before reading mutable week status and re-reads after', () => {
    for (const name of ['assign_captains', 'clear_captains', 'freeze_week']) {
      const body = fn(name);
      const lock = indexOfOrFail(body, LOCK);
      const read = indexOfOrFail(body, 'select w.group_id, w.status into v_group, v_status');
      const statusCheck = indexOfOrFail(body, 'if v_status');
      expect(lock).toBeLessThan(read);
      expect(read).toBeLessThan(statusCheck);
      // Group ownership is re-checked inside the function, under the lock.
      expect(body).toContain('if not public.is_group_admin(v_group) then');
      expect(body).toContain('if v_uid is null then');
    }
  });

  it('re-reads the match and week after taking the lock in save_match_result', () => {
    const body = fn('save_match_result');
    const lock = indexOfOrFail(body, LOCK);
    // The last match read is the post-lock re-read; the week status is read
    // only after the lock.
    const rereadMatch = body.lastIndexOf('select * into v_match from public.matches');
    const rereadWeek = indexOfOrFail(body, 'select w.status into v_week_status');
    expect(rereadMatch).toBeGreaterThan(lock);
    expect(lock).toBeLessThan(rereadWeek);
    expect(body).toContain('if v_uid is null then');
    expect(body).toContain('Only the assigned scorer or the admin can save this result.');
  });

  it('never takes the week gate inside a row trigger', () => {
    // PostgreSQL locks the target row before a BEFORE row trigger runs, so a
    // lock taken there would be acquired after a row lock and invert against
    // the RPCs that take the gate first.
    for (const name of [
      'guard_week_update',
      'guard_availability_write',
      'guard_team_member_write',
    ]) {
      const body = fn(name);
      expect(body).not.toContain('pg_advisory');
      // Triggers lock only implicitly: they never issue their own row lock.
      expect(body.toLowerCase()).not.toContain('for update');
    }
  });
});

describe('captain assignment', () => {
  it('requires exactly two distinct captains', () => {
    const body = fn('assign_captains');
    expect(body).toContain('array_agg(distinct captain_id order by captain_id)');
    expect(body).toContain('if coalesce(array_length(v_ids, 1), 0) <> 2 then');
  });

  it('requires both captains to be active members of the week group', () => {
    const body = fn('assign_captains');
    expect(body).toContain('and p.group_id = v_group');
    expect(body).toContain('and p.active;');
    expect(body).toContain('Both captains must be active players in this group.');
  });

  it('treats a missing availability row as OUT and requires both IN', () => {
    const body = fn('assign_captains');
    expect(body).toContain("array_agg(coalesce(a.status, 'out'))");
    expect(body).toContain('left join public.availability a');
    expect(body).toContain("if v_votes is null or 'in' <> all (v_votes) then");
  });

  it('enforces the 10-IN gate', () => {
    expect(fn('assign_captains')).toContain('if public.count_available_players(p_week_id) < 10 then');
    const helper = fn('count_available_players');
    expect(helper).toContain("a.status = 'in'");
    expect(helper).toContain('p.active');
    expect(helper).toContain('p.group_id = w.group_id');
  });

  it('runs every eligibility check before the destructive writes', () => {
    const body = fn('assign_captains');
    const gate = indexOfOrFail(body, 'count_available_players(p_week_id) < 10');
    const voteGate = indexOfOrFail(body, "'in' <> all (v_votes)");
    const deleteMatches = indexOfOrFail(body, 'delete from public.matches where week_id = p_week_id;');
    const deleteTeams = indexOfOrFail(body, 'delete from public.teams where week_id = p_week_id;');
    expect(gate).toBeLessThan(deleteMatches);
    expect(voteGate).toBeLessThan(deleteMatches);
    expect(deleteMatches).toBeLessThan(deleteTeams);
    expect(body).toContain("set status = 'captains_set', captains_set_at = now()");
  });

  it('never leaves a week assigned without its match', () => {
    const body = fn('assign_captains');
    expect(body).toContain('on conflict (week_id) do nothing;');
    expect(body.indexOf('insert into public.matches')).toBeLessThan(
      body.indexOf("set status = 'captains_set'"),
    );
  });
});

describe('availability rules', () => {
  it('lets a player edit only their own vote, admins the whole group', () => {
    // Votes are written only by set_availability, which checks the caller.
    const body = fn('set_availability');
    expect(body).toContain('p_player_id <> public.current_player_id()');
    expect(body).toContain('not public.is_group_admin(v_group)');
    expect(sql).not.toContain('create policy availability_update');
  });

  it('blocks writes after the week is frozen, in RLS and in the trigger', () => {
    expect(fn('set_availability')).toContain("if v_status in ('frozen', 'completed') then");
    const body = fn('guard_availability_write');
    expect(body).toContain("if v_status not in ('poll_open', 'captains_set') then");
    expect(body).toContain('Availability is frozen for this week.');
  });

  it('allows only a flag clear after the freeze', () => {
    const body = fn('guard_availability_write');
    const freezeBranch = body.slice(
      indexOfOrFail(body, "if v_status not in ('poll_open', 'captains_set') then"),
    );
    expect(freezeBranch).toContain('and old.flagged');
    expect(freezeBranch).toContain('and not new.flagged');
    expect(freezeBranch).toContain('new.status = old.status');
    expect(freezeBranch).toContain('public.is_week_scorer(new.week_id)');
    expect(freezeBranch).toContain('return new;');
  });

  it('cannot be reassigned to another week, player or id', () => {
    const body = fn('guard_availability_write');
    expect(body).toContain('Availability cannot be moved to another week.');
    expect(body).toContain('Availability cannot be reassigned to another player.');
    expect(body).toContain('Availability id cannot change.');
  });

  it('rejects cross-group players and inactive voters', () => {
    const body = fn('guard_availability_write');
    expect(body).toContain('if v_player_group is null or v_player_group <> v_group then');
    expect(body).toContain('Only active players can vote.');
  });

  it('flags a selected player who switches away from IN', () => {
    const body = fn('guard_availability_write');
    expect(body).toContain('join public.teams t on t.id = tm.team_id');
    expect(body).toContain('if new.status <> \'in\' and v_selected then');
    expect(body).toContain('new.flagged := true;');
  });
});

describe('team selection', () => {
  it('accepts only IN players of the week group', () => {
    const body = fn('guard_team_member_write');
    expect(body).toContain("if coalesce(v_vote, 'out') <> 'in' then");
    expect(body).toContain('Only players marked IN can be selected.');
    expect(body).toContain('The player must belong to this group.');
    expect(body).toContain('Inactive players cannot be selected.');
  });

  it('keeps a player out of both teams', () => {
    expect(fn('guard_team_member_write')).toContain('tm.team_id <> new.team_id');
    expect(fn('guard_team_member_write')).toContain('already in the other team');
  });

  it('lets only the admin or that team captain edit the team', () => {
    const body = fn('guard_team_member_write');
    expect(body).toContain('public.is_group_admin(v_group)');
    expect(body).toContain('public.is_team_captain(v_team)');
    expect(fn('add_team_member')).toContain('public.is_team_captain(p_team_id)');
    expect(fn('remove_team_member')).toContain('public.is_team_captain(v_team)');
  });

  it('blocks team edits after the freeze for insert, update and delete', () => {
    const trigger = sql.slice(indexOfOrFail(sql, 'drop trigger if exists team_members_guard_write'));
    expect(trigger).toContain('before insert or update or delete on public.team_members');
    const body = fn('guard_team_member_write');
    expect(body).toContain("if v_status not in ('poll_open', 'captains_set') then");
    expect(body).toContain('Teams are confirmed and locked for this week.');
    expect(body).toContain("if tg_op = 'DELETE' then");
  });

  it('cannot move a membership to another team or player', () => {
    const body = fn('guard_team_member_write');
    expect(body).toContain('A player cannot be moved to another team.');
    expect(body).toContain('A team member cannot be swapped for another player.');
  });

  it('keeps substitutes as a supported flag that is never counted as fielded', () => {
    expect(table('team_members')).toContain('is_substitute boolean not null default false');
    expect(fn('freeze_week')).toContain('and not tm.is_substitute');
  });
});

describe('confirmation and freezing', () => {
  it('requires two teams, captains in their own team, five fielded and equal sizes', () => {
    const body = fn('freeze_week');
    expect(body).toContain('if v_teams <> 2 then');
    expect(body).toContain('tm.player_id = v_team.captain_player_id');
    expect(body).toContain('must be selected in their own team before confirming');
    expect(body).toContain('if v_a < 5 or v_b < 5 then');
    expect(body).toContain('if v_a <> v_b then');
    expect(body.indexOf('captain_player_id') < body.indexOf('if v_a < 5 or v_b < 5')).toBe(true);
  });

  it('freezes atomically and is idempotent on repeat calls', () => {
    const body = fn('freeze_week');
    expect(body).toContain("if v_status = 'frozen' then\n    return;\n  end if;");
    expect(body).toContain("set status = 'frozen', frozen_at = now()");
    expect(body).toContain("and w.status = 'captains_set';");
    expect(body).toContain('on conflict (week_id) do nothing;');
  });

  it('does not create a second match when confirming again', () => {
    const body = fn('freeze_week');
    const insert = indexOfOrFail(body, 'insert into public.matches');
    expect(body.slice(insert)).toContain('on conflict (week_id) do nothing;');
  });
});

describe('match and scoring permissions', () => {
  it('requires two teams from the same week and group', () => {
    const body = fn('guard_match_write');
    expect(body).toContain('if new.group_id <> v_group then');
    expect(body).toContain('Both teams must belong to this match week.');
    expect(body).toContain('A match needs two different teams.');
  });

  it('requires the scorer to belong to the group', () => {
    expect(fn('guard_match_write')).toContain('The scorer must be a player in this group.');
  });

  it('lets only the assigned scorer or admin save a result', () => {
    const body = fn('save_match_result');
    expect(body).toContain('Only the assigned scorer or the admin can save this result.');
    expect(body).toContain('p.id = v_match.scorer_player_id and p.user_id = v_uid');
    expect(sql).not.toContain('create policy matches_update');
  });

  it('stops the scorer changing group, week, teams or scorer', () => {
    const body = fn('guard_match_write');
    // The confirmed setup is pinned for everyone, scorer and admin alike.
    expect(body).toContain('The confirmed teams cannot be changed.');
    expect(body).toContain('or new.team_a_id <> old.team_a_id');
    expect(body).toContain('or new.team_b_id <> old.team_b_id');
    expect(body).toContain('or new.week_id <> old.week_id');
    expect(body).toContain('or new.group_id <> old.group_id');
    expect(body).toContain('The result can be saved once the teams are confirmed.');
    expect(body).toContain('A match result is required to complete the match.');
  });

  it('completes the week together with the result and keeps history immutable', () => {
    const body = fn('save_match_result');
    expect(body).toContain('if p_result is null or jsonb_typeof(p_result) <> \'object\' then');
    expect(body).toContain('The result does not match the confirmed teams.');
    expect(body).toContain("set status = 'completed', completed_at = now()");
    expect(body).toContain("if v_match.status = 'completed' or v_week_status = 'completed' then");
    // The old app flow updated the week row directly; the RPC replaced it.
    expect(sql).not.toContain('create policy weeks_update');
  });
});

describe('week status transitions', () => {
  it('starts every new week as an open poll created by the admin', () => {
    const body = fn('guard_week_update');
    expect(body).toContain("if new.status <> 'poll_open' then");
    expect(body).toContain('Only the group admin can open a poll.');
    expect(fn('open_week')).toContain("'poll_open'");
    expect(sql).not.toContain('create policy weeks_insert');
  });

  it('prevents reopening a completed week and moving a week elsewhere', () => {
    const body = fn('guard_week_update');
    expect(body).toContain('A completed week cannot be reopened.');
    expect(body).toContain('A week cannot be moved to another group.');
    expect(body).toContain('A week cannot be moved to another date.');
  });

  it('lets the scorer only complete the week', () => {
    const body = fn('guard_week_update');
    expect(body).toContain('The scorer can only complete the week.');
    expect(body).toContain('The poll opening time cannot be changed now.');
    expect(body).toContain('Invalid week status transition');
    expect(body).toContain('Save the match result to complete this week.');
  });

  it('protects confirmed weeks from deletion', () => {
    expect(fn('guard_week_update')).toContain('A confirmed week cannot be deleted.');
  });
});

describe('direct status updates cannot skip workflow validation', () => {
  const guard = () => fn('guard_week_update');

  it('validates the produced week state before the role gate', () => {
    const body = guard();
    const gate = body.indexOf('if not v_admin and not public.is_week_scorer(old.id) then');
    expect(gate).toBeGreaterThan(-1);
    expect(body).toContain('if v_status_changed then');
    expect(body).toContain('v_reason := public.validate_captains_assignment(old.id);');
    expect(body).toContain('v_reason := public.validate_week_freeze(old.id);');
    // The state check runs first, so an admin gets no shortcut past it.
    expect(body.indexOf('validate_captains_assignment')).toBeLessThan(gate);
    expect(body.indexOf('validate_week_freeze')).toBeLessThan(gate);
  });

  it('requires exactly two different, active, IN captains for captains_set', () => {
    const v = fn('validate_captains_assignment');
    expect(v).toContain("'Exactly two teams are required before assigning captains.'");
    expect(v).toContain("'Both captains must be different players.'");
    expect(v).toContain("'Both captains must be active players in this group.'");
    expect(v).toContain("'Both captains must be marked IN for this week.'");
    expect(v).toContain('join public.players p on p.id = t.captain_player_id');
    expect(v).toContain('p.group_id = v_group');
    expect(v).toContain('p.active');
    expect(v).toContain("coalesce(a.status, 'out') = 'in'");
    expect(v).toContain('return null;');
  });

  it('requires two teams, captains in their own team, five fielded, equal sizes and no duplicates for frozen', () => {
    const v = fn('validate_week_freeze');
    expect(v).toContain("'Exactly two teams are required before confirming.'");
    expect(v).toContain("'Each captain must be selected in their own team before confirming.'");
    expect(v).toContain("'A player cannot be in both teams.'");
    expect(v).toContain('having count(distinct tm.team_id) > 1');
    expect(v).toContain("'Only active players marked IN can be fielded.'");
    expect(v).toContain("'Each team needs at least 5 fielded players.'");
    expect(v).toContain("'Both teams must field the same number of players.'");
    expect(v).toContain('if v_a <> v_b then');
    expect(v).toContain('not tm.is_substitute');
    expect(v).toContain('return null;');
  });

  it('writes the week status only after the teams and members are final', () => {
    const assign = fn('assign_captains');
    expect(assign.indexOf("set status = 'captains_set'")).toBeGreaterThan(
      assign.indexOf('insert into public.teams'),
    );

    const freeze = fn('freeze_week');
    expect(freeze).toContain('v_reason := public.validate_week_freeze(p_week_id);');
    expect(freeze.indexOf("set status = 'frozen'")).toBeGreaterThan(
      freeze.indexOf('select count(*) into v_a'),
    );
    expect(freeze.indexOf("set status = 'frozen'")).toBeGreaterThan(
      freeze.indexOf('insert into public.matches'),
    );
  });

  it('keeps exactly one captain pair per group on reassignment and reset', () => {
    expect(fn('assign_captains')).toContain("then 'captain' else 'player' end");

    const clear = fn('clear_captains');
    const demote = clear.indexOf("set role = 'player'");
    expect(demote).toBeGreaterThan(-1);
    expect(demote).toBeLessThan(clear.indexOf('delete from public.teams'));
    expect(clear).toContain('where t.week_id = p_week_id');
  });

  it('still rejects ordinary users and keeps the RLS gate on weeks', () => {
    expect(guard()).toContain("raise exception 'Only the group admin can change this week.'");
    // Weeks have no client write policy at all any more.
    expect(sql).not.toContain('create policy weeks_update');
  });
});

describe('group, invitation and membership escalation', () => {
  it('creates the admin player for a new group inside one function', () => {
    const body = fn('create_group');
    expect(body).toContain('if exists (select 1 from public.players p where p.user_id = v_uid) then');
    expect(body).toContain("values (v_group, v_uid, coalesce(v_display, 'Admin'), 'admin');");
    expect(body).toContain('You already belong to a group.');
  });

  it('refuses admin invitations in the RPC, the trigger and the table constraint', () => {
    expect(fn('create_invitation')).toContain('Invitations cannot grant admin access.');
    // The insert policy is gone: create_invitation() is the only way in.
    expect(sql).not.toContain('create policy invitations_insert');
    expect(fn('guard_invitation_write')).toContain('Invitations cannot grant admin access.');
    expect(table('invitations')).toContain("check (role in ('captain', 'player', 'scorer'))");
  });

  it('limits invitation management to the group admin', () => {
    expect(fn('create_invitation')).toContain('public.is_group_admin(v_group)');
    expect(policy('invitations_select')).toContain('public.is_group_admin(group_id)');
    // Creation and deletion are RPC-only, so the check lives in the functions.
    expect(sql).not.toContain('create policy invitations_insert');
    expect(sql).not.toContain('create policy invitations_delete');
    expect(fn('revoke_invitation')).toContain('Only the group admin can revoke invitations.');
    expect(fn('guard_invitation_write')).toContain('Invitations cannot be edited.');
  });

  it('redeems an invitation exactly once under a per-code lock', () => {
    const body = fn('join_group');
    expect(body).toContain("hashtext('turfxi:invite:' || v_code)");
    expect(body).toContain('for update;');
    expect(body).toContain('if v_inv.used_by is not null then');
    expect(body).toContain('if v_inv.expires_at < now() then');
    expect(body).toContain('and used_by is null;');
    expect(body).toContain('if not found then');
    expect(body).toContain('You already belong to a group.');
    expect(body.indexOf('hashtext(')).toBeLessThan(body.indexOf('for update;'));
  });

  it('never lets a non-admin change roles or reactivate players', () => {
    const body = fn('guard_player_update');
    expect(body).toContain('if not v_admin then');
    expect(body).toContain('Only the group admin can change roles or deactivate players.');
    // The table policies are gone; the same rules are enforced in update_player().
    expect(sql).not.toContain('create policy players_update');
    const rpc = fn('update_player');
    expect(rpc).toContain('Only the group admin can change roles.');
    expect(rpc).toContain('Only the group admin can activate or deactivate players.');
    expect(rpc).toContain('You can only edit your own player row.');
  });

  it('keeps at least one active admin in the group', () => {
    expect(fn('guard_player_update')).toContain('A group needs at least one active admin.');
    expect(fn('guard_player_delete')).toContain('A group needs at least one active admin.');
  });

  it('lets an admin add guests but not through the table API', () => {
    const body = fn('add_guest_player');
    expect(body).toContain('Only the group admin can add players.');
    expect(body).toContain("values (v_group, null, v_name, 'player')");
    expect(body).toContain('perform public.lock_roster(v_group);');
    expect(sql).not.toContain('create policy players_insert');
  });

  it('gives a guest no role and no way to move between groups', () => {
    expect(fn('update_player')).toContain('A guest player cannot be given a role.');
    // group_id and user_id are not parameters of update_player().
    expect(fn('update_player')).not.toContain('p_group_id');
    expect(fn('update_player')).not.toContain('p_user_id');
  });

  it('protects profile rows from being written for another user', () => {
    const body = fn('guard_profile_write');
    expect(body).toContain('if old.id <> auth.uid() then');
    expect(body).toContain('Profiles are removed with the account.');
    expect(policy('profiles_update_self')).toContain('with check (id = auth.uid())');
  });
});

describe('destructive operations and history', () => {
  it('refuses deleting a player who is part of confirmed history', () => {
    const body = fn('guard_player_delete');
    expect(body).toContain('Deactivate the player instead of deleting.');
    expect(body).toContain("and w.status in ('frozen', 'completed')");
    expect(body).toContain('join public.matches m on m.team_a_id = t.id or m.team_b_id = t.id');
  });

  it('refuses deactivating a selected player while the week is editable', () => {
    const body = fn('guard_player_update');
    expect(body).toContain('Remove them from the team before deactivating.');
    expect(body).toContain("and w.status in ('poll_open', 'captains_set')");
  });

  it('refuses deleting a group that has match history', () => {
    expect(fn('guard_group_delete')).toContain('This group has match history and cannot be deleted.');
  });

  it('treats a deactivated player as OUT everywhere', () => {
    expect(fn('count_available_players')).toContain('p.active');
    expect(fn('assign_captains')).toContain('and p.active;');
    expect(fn('is_group_admin')).toContain('and p.active');
    expect(fn('is_week_scorer')).toContain('and p.active');
  });
});

describe('RLS coverage', () => {
  it('scopes every table to the caller group', () => {
    expect(policy('groups_select')).toContain('public.is_group_member(id)');
    expect(policy('players_select')).toContain('public.is_group_member(group_id)');
    expect(policy('weeks_select')).toContain('public.is_group_member(group_id)');
    expect(policy('availability_select')).toContain('public.is_group_member(public.week_group_id(week_id))');
    expect(policy('teams_select')).toContain('public.is_group_member(public.team_group_id(id))');
    expect(policy('team_members_select')).toContain('public.is_group_member(public.team_group_id(team_id))');
    expect(policy('matches_select')).toContain('public.is_group_member(group_id)');
    expect(policy('profiles_select')).toContain('them.user_id = profiles.id');
  });

  it('never uses a blanket true policy', () => {
    expect(sql).not.toMatch(/using\s*\(\s*true\s*\)/i);
    expect(sql).not.toMatch(/with check\s*\(\s*true\s*\)/i);
  });

  it('pairs USING with WITH CHECK on every update policy', () => {
    const updates = sql.match(/create policy [\s\S]*?;/g) ?? [];
    const updatePolicies = updates.filter((block) => block.includes('for update'));
    // profiles is the only table a client may still update directly.
    expect(updatePolicies.length).toBe(1);
    expect(updatePolicies[0]).toContain('on public.profiles');
    for (const block of updatePolicies) {
      expect(block).toContain('using (');
      expect(block).toContain('with check (');
    }
  });

  it('restricts every policy to authenticated', () => {
    const policies = sql.match(/create policy [\s\S]*?for (select|insert|update|delete) to \w+/g) ?? [];
    // Only read policies remain, plus the self-scoped profiles writes.
    expect(policies.length).toBeGreaterThanOrEqual(11);
    for (const block of policies) {
      expect(block).toContain('to authenticated');
    }
    expect(sql).not.toContain('to anon');
  });

  it('lets only admins insert weeks, teams and matches', () => {
    for (const name of ['weeks_insert', 'teams_insert', 'matches_insert']) {
      expect(sql).not.toContain(`create policy ${name}`);
    }
    expect(fn('open_week')).toContain('public.is_group_admin');
  });
});

describe('realtime configuration', () => {
  it('adds tables to the publication idempotently', () => {
    const block = sql.slice(indexOfOrFail(sql, 'do $$'));
    expect(block).toContain("select 1 from pg_publication where pubname = 'supabase_realtime'");
    expect(block).toContain('from pg_publication_tables');
    expect(block).toContain('alter publication supabase_realtime add table public.%I');
    expect(block).toContain('foreach v_table in array v_tables loop');
    // Never a bare, non-idempotent add.
    expect(sql).not.toMatch(/alter publication supabase_realtime add table public\.\w+;/);
  });
});

describe('app compatibility', () => {
  it('keeps every RPC name and parameter the adapter calls', () => {
    expect(fn('create_group')).toContain('p_name text');
    expect(fn('create_invitation')).toContain('p_role text');
    expect(fn('join_group')).toContain('p_code text');
    expect(fn('add_guest_player')).toContain('p_name text');
    expect(fn('assign_captains')).toContain('p_week_id uuid, p_captain_ids uuid[]');
    expect(fn('clear_captains')).toContain('p_week_id uuid');
    expect(fn('freeze_week')).toContain('p_week_id uuid');
  });

  it('returns the shapes the adapter reads', () => {
    expect(fn('create_group')).toContain('returns uuid');
    expect(fn('join_group')).toContain('returns uuid');
    expect(fn('add_guest_player')).toContain('returns uuid');
    expect(fn('create_invitation')).toContain('returns public.invitations');
    expect(fn('create_invitation')).toContain('returning * into v_row');
    expect(fn('assign_captains')).toContain('returns void');
    expect(fn('freeze_week')).toContain('returns void');
  });

  it('keeps the column names the adapter selects and writes', () => {
    expect(table('weeks')).toContain('week_start date not null');
    expect(table('weeks')).toContain('poll_opened_at timestamptz');
    expect(table('availability')).toContain('flagged boolean not null default false');
    expect(table('matches')).toContain('scorer_player_id uuid');
    expect(table('matches')).toContain('result jsonb');
    expect(table('players')).toContain('user_id uuid references auth.users (id) on delete set null');
  });
});

describe('final audit corrections', () => {
  it('derives team names from a defined helper', () => {
    expect(sql).toContain('create or replace function public.team_name_for(p_name text)');
    expect(fn('assign_captains')).toContain('public.team_name_for(p.name)');
    expect(sql).toContain('revoke all on function public.team_name_for(text) from public, anon');
  });

  it('lets join_group redeem an invitation while blocking edits', () => {
    const body = fn('guard_invitation_write');
    expect(body).toContain('An invitation can only be redeemed by the joining user.');
    expect(body).toContain('That invitation has already been used.');
    expect(body).toContain('new.role <> old.role');
    expect(body).toContain('new.group_id <> old.group_id');
    const join = fn('join_group');
    expect(join).toContain('update public.invitations');
    expect(join).toContain('used_by');
  });

  it('keeps completed matches immutable for admins too', () => {
    const body = fn('guard_match_write');
    const immutable = indexOfOrFail(body, 'A completed match can no longer be changed.');
    const scorerPath = indexOfOrFail(body, 'if not public.is_week_scorer(old.week_id) then');
    // The guard sits outside both branches: it precedes the scorer check and
    // the update branch's admin check (the last is_group_admin call).
    const updateAdminPath = body.lastIndexOf('if not public.is_group_admin(v_group) then');
    expect(immutable).toBeLessThan(scorerPath);
    expect(immutable).toBeLessThan(updateAdminPath);
  });

  it('refuses to reopen a confirmed week', () => {
    const body = fn('guard_week_update');
    expect(body).toContain("old.status = 'frozen' and new.status not in ('frozen', 'completed')");
    expect(body).toContain('A confirmed week cannot be reopened.');
  });

  it('checks player activity through a boolean variable', () => {
    const body = fn('guard_team_member_write');
    expect(body).toContain('v_player_active boolean');
    expect(body).toContain('select p.group_id, p.active into v_player_group, v_player_active');
    expect(body).toContain('if not v_player_active then');
  });

  it('saves results through the atomic RPC from the adapter', () => {
    expect(adapterSource).toContain("rpc('save_match_result'");
    expect(adapterSource).toContain('p_match_id: matchId');
    expect(adapterSource).toContain('p_result: result');
  });
});

describe('direct update bypass guards', () => {
  const weekGuard = () => fn('guard_week_update');
  const matchGuard = () => fn('guard_match_write');

  it('enforces the four workflow transitions for admins as well', () => {
    const body = weekGuard();

    const pairs = [...body.matchAll(/\(old\.status = '(\w+)' and new\.status = '(\w+)'\)/g)].map(
      (m) => `${m[1]}->${m[2]}`,
    );

    expect(pairs.sort()).toEqual(
      ['captains_set->frozen', 'captains_set->poll_open', 'frozen->completed', 'poll_open->captains_set'].sort(),
    );

    expect(body).toContain("raise exception 'Invalid week status transition: % to %.', old.status, new.status;");

    // The matrix must run before the caller's role is even resolved, and the
    // old "admins may set any status" branch must be gone.
    expect(body).not.toContain('if v_admin then');
    const matrixAt = indexOfOrFail(body, 'Invalid week status transition');
    const adminAt = indexOfOrFail(body, 'v_admin := public.is_group_admin(old.group_id);');
    expect(matrixAt).toBeLessThan(adminAt);
  });

  it('rejects status jumps such as poll_open to frozen or completed', () => {
    const body = weekGuard();
    const matrix = body.slice(
      indexOfOrFail(body, 'v_status_changed := new.status <> old.status;'),
      indexOfOrFail(body, 'The workflow timestamps do not match the week status.'),
    );

    expect(matrix).toContain("new.status <> old.status");
    // Jumping straight to a later stage is not one of the allowed pairs.
    expect(matrix).not.toContain("old.status = 'poll_open' and new.status = 'frozen'");
    expect(matrix).not.toContain("old.status = 'poll_open' and new.status = 'completed'");
    expect(matrix).not.toContain("old.status = 'frozen' and new.status = 'captains_set'");
    expect(matrix).not.toContain("old.status = 'completed' and new.status");
    expect(body).toContain("raise exception 'A completed week cannot be reopened.';");
  });

  it('binds every workflow timestamp to its own transition', () => {
    const body = weekGuard();

    expect(body).toContain("raise exception 'The workflow timestamps do not match the week status.';");
    expect(body).toContain("raise exception 'The captain assignment time is set by the captain workflow.';");
    expect(body).toContain("raise exception 'The confirmation time is set by the confirmation workflow.';");
    expect(body).toContain("raise exception 'The completion time is set by the result workflow.';");
    expect(body).toContain("raise exception 'The workflow timestamps are out of order.';");

    // frozen_at may only be stamped by captains_set -> frozen.
    const frozenBinding = indexOfOrFail(body, 'The confirmation time is set by the confirmation workflow.');
    const frozenRule = body.slice(frozenBinding - 400, frozenBinding);
    expect(frozenRule).toContain("old.status = 'captains_set' and new.status = 'frozen'");

    // completed_at may only be stamped by frozen -> completed.
    const doneBinding = indexOfOrFail(body, 'The completion time is set by the result workflow.');
    const doneRule = body.slice(doneBinding - 400, doneBinding);
    expect(doneRule).toContain("old.status = 'frozen' and new.status = 'completed'");

    // The poll opening time cannot be moved once the poll stage is over.
    expect(body).toContain("if old.status <> 'poll_open'");
    expect(body).toContain("or new.poll_opened_at < old.poll_opened_at then");

    // Timestamp rules run before the admin check, so admins cannot edit them.
    const timestampsAt = indexOfOrFail(body, 'The workflow timestamps do not match the week status.');
    const adminAt = indexOfOrFail(body, 'v_admin := public.is_group_admin(old.group_id);');
    expect(timestampsAt).toBeLessThan(adminAt);
  });

  it('requires a stored result before a week can be completed', () => {
    const body = weekGuard();

    expect(body).toContain('select * into v_match from public.matches m where m.week_id = old.id;');
    expect(body).toContain("v_match.status <> 'completed'");
    expect(body).toContain('not public.match_has_result(v_match.result)');
    expect(body).toContain("raise exception 'Save the match result to complete this week.';");

    const completionGate = indexOfOrFail(body, "if old.status = 'frozen' and new.status = 'completed' then");
    expect(completionGate).toBeLessThan(indexOfOrFail(body, 'Save the match result to complete this week.'));
  });

  it('refuses a direct match completion without a valid result', () => {
    const body = matchGuard();

    expect(body).toContain('if not public.match_has_result(new.result) then');
    expect(body).toContain("raise exception 'A match result is required to complete the match.';");
    expect(body).toContain("raise exception 'The result can be saved once the teams are confirmed.';");
    expect(body).toContain("raise exception 'The result is saved when the match is completed.';");
    expect(body).toContain("raise exception 'The play date is set when the result is saved.';");
    expect(body).toContain("raise exception 'The match can only be completed.';");
    expect(body).toContain("raise exception 'A match is created without a result.';");

    // No admin shortcut around the result requirement.
    expect(body).not.toContain('if v_admin then');
    const resultAt = indexOfOrFail(body, 'A match result is required to complete the match.');
    const permissionAt = indexOfOrFail(body, 'Only the assigned scorer or the admin can change this match.');
    expect(permissionAt).toBeLessThan(resultAt);
  });

  it('locks confirmed teams and match identity for admins too', () => {
    const body = matchGuard();

    expect(body).toContain("raise exception 'The confirmed teams cannot be changed.';");
    expect(body).toContain('or new.team_a_id <> old.team_a_id');
    expect(body).toContain('or new.team_b_id <> old.team_b_id');
    expect(body).toContain('or new.week_id <> old.week_id');
    expect(body).toContain('or new.group_id <> old.group_id');

    // The pinning is universal: the old scorer-only setup rule is gone.
    expect(body).not.toContain('The scorer cannot change the match setup.');

    const teamsAt = indexOfOrFail(body, 'The confirmed teams cannot be changed.');
    const statusAt = indexOfOrFail(body, 'The match can only be completed.');
    expect(teamsAt).toBeLessThan(statusAt);
  });

  it('keeps the legitimate RPC workflows and adapter calls intact', () => {
    // Every status write lives in exactly one workflow function.
    expect(fn('assign_captains')).toContain("set status = 'captains_set', captains_set_at = now()");
    expect(fn('clear_captains')).toContain("set status = 'poll_open', captains_set_at = null");
    expect(fn('freeze_week')).toContain("set status = 'frozen', frozen_at = now()");
    expect(fn('save_match_result')).toContain("set status = 'completed', completed_at = now()");

    // The adapter never writes workflow state directly.
    expect(adapterSource).not.toContain(".from('weeks').update(");
    expect(adapterSource).not.toContain(".from('matches').update({ status");
    expect(adapterSource).toContain("rpc('assign_captains'");
    expect(adapterSource).toContain("rpc('clear_captains'");
    expect(adapterSource).toContain("rpc('freeze_week'");

    // assignScorer still updates the scorer column directly, so the guard must
    // keep permitting that until the match is completed.
    expect(adapterSource).toContain(".from('matches')");
    expect(adapterSource).toContain("client.rpc('assign_scorer'");
  });

  it('only accepts a real JSON result object as a stored result', () => {
    const body = fn('match_has_result');
    expect(body).toContain("jsonb_typeof(p_result) = 'object'");
    expect(body).toContain("p_result <> '{}'::jsonb");
    expect(sql).toContain('revoke all on function public.match_has_result(jsonb) from public, anon');
  });
});

describe('week concurrency and captain eligibility', () => {
  const weekGuard = () => fn('guard_week_update');

  it('requires ten IN players on the direct captain-assignment path too', () => {
    const validator = fn('validate_captains_assignment');

    // Same helper assign_captains() uses, so both paths share one threshold.
    expect(validator).toContain('if public.count_available_players(p_week_id) < 10 then');
    expect(validator).toContain(
      "return 'At least 10 active players must be marked IN before captains are assigned.';",
    );
    expect(fn('assign_captains')).toContain('public.count_available_players(p_week_id) < 10');

    // The gate runs before the validator can report success.
    expect(indexOfOrFail(validator, 'count_available_players(p_week_id) < 10')).toBeLessThan(
      indexOfOrFail(validator, 'return null;'),
    );
  });

  it('runs that gate on a direct poll_open -> captains_set update', () => {
    const body = weekGuard();

    expect(body).toContain('v_reason := public.validate_captains_assignment(old.id);');
    expect(body).toContain("raise exception '%', v_reason;");

    // Checked before the role gate, so an admin gets no shortcut.
    expect(indexOfOrFail(body, 'v_reason := public.validate_captains_assignment(old.id);')).toBeLessThan(
      indexOfOrFail(body, 'if not v_admin and not public.is_week_scorer(old.id) then'),
    );
  });

  it('takes the week gate as the first lock in every workflow RPC', () => {
    for (const name of WORKFLOW_FUNCTIONS) {
      const body = fn(name);
      const gate = indexOfOrFail(body, LOCK);

      // No row lock and no write may precede the gate, or the order inverts.
      const rowLock = body.toLowerCase().indexOf('for update');
      if (rowLock >= 0) expect(gate).toBeLessThan(rowLock);
      for (const dml of ['delete from public.', 'update public.', 'insert into public.']) {
        const at = body.indexOf(dml);
        if (at >= 0) expect(gate).toBeLessThan(at);
      }
    }
  });

  it('locks rows in one canonical order inside freeze_week', () => {
    const body = fn('freeze_week');
    const gate = indexOfOrFail(body, LOCK);
    const teams = indexOfOrFail(body, 'order by t.id\n      for update;');
    const members = indexOfOrFail(body, 'for update of tm;');
    const availability = body.lastIndexOf('for update;');

    expect(gate).toBeLessThan(teams);
    expect(teams).toBeLessThan(members);
    expect(members).toBeLessThan(availability);

    // Members are locked through their team, in a deterministic order.
    expect(body).toContain('join public.teams t on t.id = tm.team_id');
    expect(body).toContain('order by tm.team_id, tm.player_id');
  });

  it('keeps the gate on one key across every workflow RPC', () => {
    for (const name of WORKFLOW_FUNCTIONS) {
      const body = fn(name);
      expect(body).toContain(`perform pg_advisory_xact_lock(${LOCK}`);
      // One key only: no blocking, session-level second week lock.
      expect(body).not.toContain("pg_advisory_lock(hashtext('turfxi:week:");
    }
  });

  it('checks captain availability at freeze even for a substitute-flagged row', () => {
    const validator = fn('validate_week_freeze');

    expect(validator).toContain('join public.players p on p.id = t.captain_player_id');
    expect(validator).toContain('p.group_id <> v_group');
    expect(validator).toContain('or not p.active');
    expect(validator).toContain("coalesce(a.status, 'out') <> 'in'");
    expect(validator).toContain(
      "return 'Both captains must be active players of this group marked IN for this week.';",
    );

    // The captain check reads teams/players, so an is_substitute member row
    // cannot hide an OUT or inactive captain.
    const start = indexOfOrFail(
      validator,
      'join public.players p on p.id = t.captain_player_id',
    );
    const end = indexOfOrFail(
      validator,
      "return 'Both captains must be active players of this group marked IN for this week.';",
    );
    expect(validator.slice(start, end)).not.toContain('team_members');

    // And the guard applies it to a direct captains_set -> frozen update.
    expect(weekGuard()).toContain('v_reason := public.validate_week_freeze(old.id);');
  });
});
