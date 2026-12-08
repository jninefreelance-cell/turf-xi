import { describe, expect, it } from 'vitest';
import migrationSql from '../../supabase/migrations/0001_init.sql?raw';

/**
 * Static regression tests for supabase/migrations/0001_init.sql.
 *
 * These assert the security properties of the migration text itself, so a future
 * edit cannot silently reopen the holes that were fixed before the database is
 * provisioned. They do not connect to Postgres; runtime behaviour is verified
 * once a Supabase project is connected.
 */
const sql = migrationSql;
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const flatSql = flat(sql);

function extract(pattern: RegExp, label: string): string {
  const match = sql.match(pattern);
  if (!match) throw new Error(`Could not find ${label} in the migration`);
  return flat(match[0]);
}

const policy = (table: string, name: string) =>
  extract(new RegExp(`create policy ${name} on public\\.${table}[\\s\\S]*?;`, 'i'), `policy ${name} on ${table}`);

const fn = (name: string) =>
  extract(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`, 'i'), `function ${name}`);

const trigger = (name: string) =>
  extract(new RegExp(`create trigger ${name}[\\s\\S]*?;`, 'i'), `trigger ${name}`);

const WEEK_EDITABLE = 'public.week_is_editable';

describe('team membership is immutable once a week is frozen or completed', () => {
  it('guards every write verb, not just insert and update', () => {
    expect(trigger('team_members_guard_write')).toContain(
      'before insert or update or delete on public.team_members',
    );
  });

  it('rejects frozen and completed weeks inside the trigger', () => {
    const guard = fn('guard_team_member_write');
    expect(guard).toContain("v_status in ('frozen', 'completed')");
    expect(guard).toContain('Teams are confirmed and locked for this week.');
  });

  it('checks the week status before the delete path can return', () => {
    const guard = fn('guard_team_member_write');
    const lockCheck = guard.indexOf("v_status in ('frozen', 'completed')");
    const deleteReturn = guard.indexOf("if tg_op = 'DELETE' then return old;");
    expect(lockCheck).toBeGreaterThan(-1);
    expect(deleteReturn).toBeGreaterThan(-1);
    expect(lockCheck).toBeLessThan(deleteReturn);
  });

  it('requires an editable week in the insert, update and delete policies', () => {
    for (const name of ['team_members_insert', 'team_members_update', 'team_members_delete']) {
      expect(policy('team_members', name), name).toContain(`${WEEK_EDITABLE}(public.team_week_id(team_id))`);
    }
  });

  it('still lets captains select players while the week is open', () => {
    expect(policy('team_members', 'team_members_insert')).toContain('public.is_team_captain(team_id)');
    expect(policy('team_members', 'team_members_delete')).toContain('public.is_team_captain(team_id)');
    expect(policy('team_members', 'team_members_update')).toContain('public.is_team_captain(team_id)');
  });
});

describe('availability updates are pinned to one open week and player', () => {
  it('applies the editability and ownership checks to both USING and WITH CHECK', () => {
    const body = policy('availability', 'availability_update');
    const parts = body.split('with check');
    expect(parts).toHaveLength(2);
    expect(parts[0]).toContain(`${WEEK_EDITABLE}(week_id)`);
    expect(parts[1]).toContain(`${WEEK_EDITABLE}(week_id)`);
    expect(parts[1]).toContain('player_id = public.current_player_id()');
    expect(parts[1]).toContain('public.is_group_member(public.week_group_id(week_id))');
  });

  it('refuses to move a vote to another week or another player', () => {
    const guard = fn('guard_availability_write');
    expect(guard).toContain('new.week_id is distinct from old.week_id');
    expect(guard).toContain('new.player_id is distinct from old.player_id');
    expect(guard).toContain('A vote cannot be moved to another week or player.');
  });

  it('refuses votes on a closed poll and across groups', () => {
    const guard = fn('guard_availability_write');
    expect(guard).toContain(`${WEEK_EDITABLE}(new.week_id)`);
    expect(guard).toContain('Availability is frozen for this week.');
    expect(guard).toContain('v_player_group <> v_group');
    expect(guard).toContain("Players can only vote in their own group''s week.");
  });

  it('keeps the insert policy restricted to the caller or an admin', () => {
    const body = policy('availability', 'availability_write');
    expect(body).toContain(`${WEEK_EDITABLE}(week_id)`);
    expect(body).toContain('player_id = public.current_player_id()');
    expect(body).toContain('public.is_group_admin(public.week_group_id(week_id))');
  });
});

describe('selection always validates group membership', () => {
  it('requires the selected player to belong to the week group', () => {
    const guard = fn('guard_team_member_write');
    expect(guard).toContain('where p.id = v_player and p.group_id = v_group');
    expect(guard).toContain('Only players from this group can be selected.');
  });

  it('requires an IN vote and one team per player', () => {
    const guard = fn('guard_team_member_write');
    expect(guard).toContain("v_vote is distinct from 'in'");
    expect(guard).toContain('Only players marked IN can be selected.');
    expect(guard).toContain('That player is already in the other team.');
    expect(guard).toContain('Remove the player and select again instead of moving the record.');
  });

  it('checks the captain belongs to the week group', () => {
    const guard = fn('guard_team_row');
    expect(guard).toContain('v_captain_group <> v_week_group');
    expect(guard).toContain('The captain must be a player in this group.');
    expect(guard).toContain('A team cannot be moved to another week or captain.');
  });

  it('checks group, team-week and scorer integrity on matches', () => {
    const guard = fn('guard_match_write');
    expect(guard).toContain('new.group_id <> v_week_group');
    expect(guard).toContain('v_team_a_week is distinct from new.week_id');
    expect(guard).toContain('The scorer must be a player in this group.');
  });

  it('re-checks membership in the confirm-teams RPC', () => {
    expect(fn('freeze_week')).toContain('p.group_id <> v_group');
    expect(fn('freeze_week')).toContain('Every selected player must belong to this group.');
  });
});

const TEN_IN_GATE = 'public.count_available_players(p_week_id) < 10';

describe('assign_captains requires a full IN poll and IN captains', () => {
  it('counts active IN players for the week and refuses fewer than ten', () => {
    const helper = fn('count_available_players');
    expect(helper).toContain("a.status = 'in'");
    expect(helper).toContain('p.active');
    expect(helper).toContain('a.week_id = p_week');

    const assign = fn('assign_captains');
    expect(assign).toContain(`if ${TEN_IN_GATE} then`);
    expect(assign).toContain('Captain assignment opens once at least 10 players are IN for this week.');
    // The gate must be evaluated before anything is destroyed.
    expect(assign.indexOf(TEN_IN_GATE)).toBeGreaterThan(-1);
    expect(assign.indexOf(TEN_IN_GATE)).toBeLessThan(assign.indexOf('delete from public.matches'));
  });

  it('requires both captains to be active, in this group, and marked IN', () => {
    const assign = fn('assign_captains');
    expect(assign).toContain('players.group_id = v_group and players.active');
    expect(assign).toContain('Both captains must be active players in this group.');

    // A captain without a vote row must not pass: the left join defaults to OUT.
    expect(assign).toContain("select array_agg(coalesce(a.status, 'out')) into v_votes");
    expect(assign).toContain('left join public.availability a on a.player_id = id and a.week_id = p_week_id');
    expect(assign).toContain("if 'in' <> all (v_votes) then");
    expect(assign).toContain('Both captains must be marked IN for this week.');
    expect(assign.indexOf("'in' <> all (v_votes)")).toBeLessThan(
      assign.indexOf('delete from public.matches'),
    );
  });

  it('stays atomic: one advisory lock, caller checked, status re-read under it', () => {
    const assign = fn('assign_captains');
    expect(assign).toContain("perform pg_advisory_xact_lock(hashtext('turfxi:week:' || p_week_id::text))");
    expect(assign.match(/pg_advisory_xact_lock/g)).toHaveLength(1);
    expect(assign).toContain("if auth.uid() is null then raise exception 'Not signed in.';");

    const lock = assign.indexOf('pg_advisory_xact_lock');
    expect(assign.indexOf('Only an admin can assign captains.')).toBeLessThan(lock);
    // The editable-status check runs after the lock is taken, on committed state.
    expect(lock).toBeLessThan(assign.indexOf("v_status not in ('poll_open', 'captains_set')"));

    // Still exactly one rewrite of teams and one match row, inside the same call.
    expect(assign.match(/delete from public.teams where week_id = p_week_id/g)).toHaveLength(1);
    expect(assign).toContain("set status = 'captains_set', captains_set_at = now()");
    expect(assign).toContain("values (v_group, p_week_id, v_team_a, v_team_b, 'scheduled')");
  });
});

describe('freeze_week verifies captains and keeps team sizes intact', () => {
  it('requires each captain to be selected in their own team', () => {
    const freeze = fn('freeze_week');
    expect(freeze).toContain('tm.team_id = v_team.id and tm.player_id = v_team.captain_player_id');
    expect(freeze).toContain('must be selected in their own team before confirming');
    // The captain check must run before the week is frozen.
    expect(freeze.indexOf('v_team.captain_player_id')).toBeGreaterThan(-1);
    expect(freeze.indexOf('v_team.captain_player_id')).toBeLessThan(
      freeze.indexOf("set status = 'frozen', frozen_at = now()"),
    );
  });

  it('keeps equal fielded sides of at least five and leaves substitutes out', () => {
    const freeze = fn('freeze_week');
    expect(freeze).toContain('and not is_substitute');
    expect(freeze).toContain('v_a < 5 or v_b < 5');
    expect(freeze).toContain('v_a <> v_b');
    expect(freeze).toContain('v_teams <> 2');
    expect(freeze).toContain('on conflict (week_id) do nothing');
  });
});

describe('policies, definer functions and RPC grants are locked down', () => {
  it('never ships an always-true policy', () => {
    expect(flatSql).not.toMatch(/using \(\s*true\s*\)/i);
    expect(flatSql).not.toMatch(/with check \(\s*true\s*\)/i);
  });

  it('drops every policy it creates and targets authenticated only', () => {
    const statements = sql.match(/create policy[\s\S]*?;/g) ?? [];
    expect(statements.length).toBeGreaterThan(25);

    for (const statement of statements) {
      const head = statement.match(/create policy (\w+) on public\.(\w+)/);
      expect(head, flat(statement).slice(0, 80)).not.toBeNull();
      const [, name, table] = head as RegExpMatchArray;
      // Idempotent re-runs: every created policy has a matching drop first.
      expect(flatSql).toContain(`drop policy if exists ${name} on public.${table}`);
      expect(flat(statement)).toContain('to authenticated');
    }
  });

  it('pins search_path on every SECURITY DEFINER function', () => {
    const marker = 'security definer';
    let index = flatSql.indexOf(marker);
    let count = 0;
    while (index !== -1) {
      count += 1;
      const window = flatSql.slice(index, index + 160);
      expect(window, `definer function near: ${window.slice(0, 90)}`).toContain('set search_path');
      index = flatSql.indexOf(marker, index + marker.length);
    }
    expect(count).toBeGreaterThanOrEqual(26);
  });

  it('grants workflow RPCs to authenticated and revokes anon/public', () => {
    const rpcs = [
      'create_group(text)',
      'create_invitation(text)',
      'join_group(text)',
      'add_guest_player(text)',
      'assign_captains(uuid, uuid[])',
      'clear_captains(uuid)',
      'freeze_week(uuid)',
    ];
    for (const signature of rpcs) {
      expect(flatSql).toContain(`revoke all on function public.${signature} from public, anon`);
      expect(flatSql).toContain(`grant execute on function public.${signature} to authenticated`);
    }
    expect(flatSql).not.toMatch(/grant execute[^;]*to anon/);
    expect(flatSql).not.toMatch(/grant execute[^;]*to public/);
  });

  it('keeps RLS helpers off anon and trigger functions off every role', () => {
    for (const helper of [
      'current_player_id()',
      'current_group_id()',
      'is_group_member(uuid)',
      'is_group_admin(uuid)',
      'week_group_id(uuid)',
      'team_group_id(uuid)',
      'is_team_captain(uuid)',
      'week_is_editable(uuid)',
      'count_available_players(uuid)',
    ]) {
      expect(flatSql).toContain(`revoke all on function public.${helper} from public, anon`);
      expect(flatSql).toContain(`grant execute on function public.${helper} to authenticated`);
    }

    for (const triggerFn of [
      'handle_new_user()',
      'guard_player_update()',
      'guard_team_row()',
      'guard_team_member_write()',
      'guard_availability_write()',
      'guard_week_update()',
      'guard_match_write()',
    ]) {
      expect(flatSql).toContain(
        `revoke all on function public.${triggerFn} from public, anon, authenticated`,
      );
    }
  });

  it('revokes anonymous table access and drops the old validator', () => {
    expect(flatSql).toContain('revoke all on all tables in schema public from anon');
    expect(flatSql).toContain('drop function if exists public.validate_team_member()');
    expect(sql).not.toMatch(/create or replace function public\.validate_team_member/);
  });

  it('enables row level security on every application table', () => {
    for (const table of [
      'profiles',
      'groups',
      'players',
      'invitations',
      'weeks',
      'availability',
      'teams',
      'team_members',
      'matches',
    ]) {
      expect(flatSql).toContain(`alter table public.${table} enable row level security`);
    }
  });

  it('restricts week mutation to admins, plus scorer completion only', () => {
    const guard = fn('guard_week_update');
    expect(guard).toContain('A week cannot be moved to another group.');
    expect(guard).toContain('A week cannot be moved to another start date.');
    expect(guard).toContain("new.status not in ('completed', old.status)");
    expect(policy('weeks', 'weeks_update')).toContain('public.is_week_scorer(id)');
  });
});

describe('existing TURF XI workflow is preserved', () => {
  it('only poll_open and captains_set weeks are editable', () => {
    expect(fn('week_is_editable')).toContain("status in ('poll_open', 'captains_set')");
  });

  it('admin still opens polls and assigns exactly two captains', () => {
    expect(policy('weeks', 'weeks_insert')).toContain('public.is_group_admin(group_id)');
    const assign = fn('assign_captains');
    expect(assign).toContain('array_length(v_ids, 1) <> 2');
    expect(assign).toContain(TEN_IN_GATE);
    expect(assign).toContain("set status = 'captains_set', captains_set_at = now()");
    expect(assign).toContain("values (v_group, p_week_id, v_team_a, v_team_b, 'scheduled')");
  });

  it('confirming a week still enforces equal sides of at least five', () => {
    const freeze = fn('freeze_week');
    expect(freeze).toContain("set status = 'frozen', frozen_at = now()");
    expect(freeze).toContain('v_a < 5 or v_b < 5');
    expect(freeze).toContain('v_a <> v_b');
    expect(freeze).toContain('v_teams <> 2');
    expect(freeze).toContain('tm.player_id = v_team.captain_player_id');
  });

  it('captains and admins keep team editing before confirmation', () => {
    expect(policy('teams', 'teams_insert')).toContain('public.is_group_admin(public.week_group_id(week_id))');
    expect(policy('teams', 'teams_update')).toContain('public.is_team_captain(id)');
    expect(policy('teams', 'teams_delete')).toContain('public.is_team_captain(id)');
  });

  it('the scorer can still save a result', () => {
    expect(policy('matches', 'matches_update')).toContain('public.is_week_scorer(week_id)');
    expect(fn('guard_match_write')).toContain('Only an admin can change the match setup.');
  });

  it('joining, invitations and guest players remain admin/authenticated only', () => {
    expect(fn('create_invitation')).toContain("p_role not in ('captain', 'player', 'scorer')");
    expect(fn('create_invitation')).toContain('Invitations cannot grant admin access.');
    expect(fn('join_group')).toContain('That invitation has already been used.');
    expect(fn('add_guest_player')).toContain('Only an admin can add players.');
    expect(policy('invitations', 'invitations_select')).toContain('public.is_group_admin(group_id)');
  });

  it('a selected player voting OUT can still be flagged for review', () => {
    expect(flatSql).toContain('flagged boolean not null default false');
    expect(policy('availability', 'availability_update')).toContain('public.current_player_id()');
  });
});
