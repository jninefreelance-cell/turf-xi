import { describe, expect, it } from 'vitest';
import migrationSql from '../../supabase/migrations/0001_init.sql?raw';
import adapterSource from './db/supabase.ts?raw';

/**
 * Static checks for the locked write path.
 *
 * The design: every client mutation that can affect a week's workflow goes
 * through a SECURITY DEFINER RPC that takes the per-week advisory lock before it
 * reads the week status or writes a row, and the underlying tables are
 * read-only for the authenticated role. These tests fail if a direct write path
 * is reintroduced, or if a locked RPC loses its gate, its status re-read or its
 * frozen-week rejection.
 *
 * They are static: they prove what the SQL and the adapter say, not what
 * PostgreSQL does at runtime.
 */

const WEEK_TABLES = ['weeks', 'availability', 'teams', 'team_members', 'matches'] as const;

/** The client mutation RPCs and the gate key each one takes. */
const CLIENT_RPCS = [
  'open_week',
  'set_availability',
  'resolve_availability_review',
  'add_team_member',
  'remove_team_member',
  'set_team_substitute',
  'assign_scorer',
] as const;

/** The admin workflow RPCs that already serialised on the week gate. */
const WORKFLOW_RPCS = [
  'assign_captains',
  'clear_captains',
  'freeze_week',
  'save_match_result',
] as const;

const LOCKED_RPCS = [...CLIENT_RPCS, ...WORKFLOW_RPCS] as const;

function fnBlock(name: string): string {
  const start = migrationSql.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name}() is missing from the migration`).toBeGreaterThan(-1);
  const end = migrationSql.indexOf('$$;', start);
  expect(end, `${name}() has no closing $$`).toBeGreaterThan(start);
  return migrationSql.slice(start, end);
}

describe('locked write path: no direct client writes', () => {
  it('grants clients SELECT only on the week-workflow tables', () => {
    for (const table of WEEK_TABLES) {
      const grants = migrationSql
        .split('\n')
        .filter((line) => line.startsWith('grant ') && line.includes(`on public.${table} to`));
      expect(grants, `expected exactly one grant for ${table}`).toHaveLength(1);
      expect(grants[0], `${table} must be read-only for clients`).toMatch(
        new RegExp(`^grant select on public\\.${table} to authenticated;$`),
      );
    }
  });

  it('keeps no client write policy on the week-workflow tables', () => {
    const removed = [
      'weeks_insert',
      'weeks_update',
      'weeks_delete',
      'availability_write',
      'availability_update',
      'teams_insert',
      'teams_update',
      'teams_delete',
      'team_members_insert',
      'team_members_update',
      'team_members_delete',
      'matches_insert',
      'matches_update',
    ];
    for (const policy of removed) {
      expect(migrationSql, `${policy} must not exist`).not.toContain(`create policy ${policy}`);
      expect(migrationSql, `${policy} must be dropped explicitly`).toContain(
        `drop policy if exists ${policy}`,
      );
    }
  });

  it('has no remaining write policy that skips the week gate', () => {
    // Only roster, group and invitation tables may keep client write policies.
    const writable = ['profiles', 'groups', 'players', 'invitations'];
    const writePolicies = [...migrationSql.matchAll(/create policy (\w+) on public\.(\w+)\s+for (insert|update|delete)/g)];
    expect(writePolicies.length).toBeGreaterThan(0);
    for (const [, name, table] of writePolicies) {
      expect(writable, `policy ${name} on ${table} bypasses the week gate`).toContain(table);
    }
  });

  it('never writes a week-workflow table directly from the adapter', () => {
    for (const table of WEEK_TABLES) {
      const direct = new RegExp(
        `\\.from\\('${table}'\\)[\\s\\S]{0,240}?\\.(insert|update|delete|upsert)\\(`,
      );
      expect(adapterSource, `adapter must not write ${table} directly`).not.toMatch(direct);
    }
  });

  it('routes every week-workflow mutation through its RPC', () => {
    for (const rpc of LOCKED_RPCS) {
      expect(adapterSource, `adapter must call ${rpc}()`).toContain(`client.rpc('${rpc}'`);
    }
  });
});

describe('locked write path: every mutation takes the week gate first', () => {
  it('acquires the advisory lock before reading the week or writing a row', () => {
    for (const name of LOCKED_RPCS) {
      const body = fnBlock(name);
      const gate = body.indexOf('pg_advisory_xact_lock');
      expect(gate, `${name}() takes no week gate`).toBeGreaterThan(-1);

      // The status read must come after the gate, otherwise a concurrent freeze
      // could commit between the check and the write.
      const statusRead = body.search(/from public\.weeks w/);
      expect(statusRead, `${name}() never re-reads the week`).toBeGreaterThan(-1);
      expect(gate, `${name}() reads the week before taking the gate`).toBeLessThan(statusRead);

      const firstWrite = body.search(/\n\s*(insert into|update public\.|delete from)/);
      if (firstWrite > -1) {
        expect(gate, `${name}() writes before taking the gate`).toBeLessThan(firstWrite);
      }
    }
  });

  it('uses one week key for every workflow mutation', () => {
    for (const name of LOCKED_RPCS.filter((rpc) => rpc !== 'open_week')) {
      expect(fnBlock(name), `${name}() must use the shared week key`).toContain(
        "hashtext('turfxi:week:' || ",
      );
    }
  });

  it('keys open_week on the group and date, since the week row does not exist yet', () => {
    const body = fnBlock('open_week');
    expect(body).toContain("hashtext('turfxi:open:' || v_group::text");
    // No other function may take that key, or the two families could invert.
    const otherUsers = migrationSql
      .split('create or replace function')
      .slice(1)
      .filter((block) => block.includes("turfxi:open:") && !block.startsWith(' public.open_week('));
    expect(otherUsers).toHaveLength(0);
  });

  it('re-reads the week status inside every client mutation', () => {
    for (const name of LOCKED_RPCS) {
      const body = fnBlock(name);
      expect(body, `${name}() must re-read w.status`).toMatch(/w\.status/);
    }
  });
});

describe('locked write path: authorization and frozen-week rejection', () => {
  it('authenticates the caller and pins search_path in every RPC', () => {
    for (const name of LOCKED_RPCS) {
      const body = fnBlock(name);
      expect(body, `${name}() must be SECURITY DEFINER`).toContain('security definer');
      expect(body, `${name}() must pin search_path`).toContain('set search_path = public, pg_temp');
    }
    // The client mutation RPCs reject an anonymous caller explicitly, before any
    // lock or row read.
    for (const name of CLIENT_RPCS) {
      expect(fnBlock(name), `${name}() must require a signed-in user`).toContain(
        'auth.uid() is null',
      );
    }
  });

  it('checks group membership and role in every RPC', () => {
    for (const name of LOCKED_RPCS) {
      const body = fnBlock(name);
      const checks = body.match(/public\.(is_group_admin|is_group_member|is_team_captain|is_week_scorer)\(/g) ?? [];
      expect(checks.length, `${name}() checks no role or membership`).toBeGreaterThan(0);
    }
  });

  it('rejects edits once the week is frozen or completed', () => {
    for (const name of [
      'set_availability',
      'resolve_availability_review',
      'add_team_member',
      'remove_team_member',
      'set_team_substitute',
    ]) {
      expect(fnBlock(name), `${name}() must reject a frozen week`).toMatch(
        /v_status (in \('frozen', 'completed'\)|not in \('poll_open', 'captains_set'\))/,
      );
    }
    expect(fnBlock('assign_scorer')).toContain("v_status = 'completed'");
  });

  it('only lets a player change their own vote unless they are an admin', () => {
    const body = fnBlock('set_availability');
    expect(body).toContain('p_player_id <> public.current_player_id()');
    expect(body).toContain('not public.is_group_admin(v_group)');
  });

  it('validates the selected player in add_team_member', () => {
    const body = fnBlock('add_team_member');
    expect(body).toContain("v_player_vote is distinct from 'in'");
    expect(body).toContain('v_player_group <> v_group');
    expect(body).toContain('not v_player_active');
    expect(body).toContain('v_other_team is not null');
  });

  it('keeps the scorer assignment admin-only', () => {
    const body = fnBlock('assign_scorer');
    expect(body).toContain('Only the group admin can assign the scorer.');
    expect(body).not.toContain('is_week_scorer');
  });
});

describe('locked write path: RPC exposure', () => {
  it('exposes each RPC to authenticated callers only', () => {
    const signatures = [
      'open_week(date)',
      'set_availability(uuid, uuid, text)',
      'resolve_availability_review(uuid, text)',
      'add_team_member(uuid, uuid)',
      'remove_team_member(uuid)',
      'set_team_substitute(uuid, boolean)',
      'assign_scorer(uuid, uuid)',
    ];
    for (const signature of signatures) {
      expect(migrationSql).toContain(`revoke all on function public.${signature} from public, anon;`);
      expect(migrationSql).toContain(`grant execute on function public.${signature} to authenticated;`);
    }
  });

  it('takes no advisory lock inside a row trigger', () => {
    for (const trigger of [
      'guard_week_update',
      'guard_availability_write',
      'guard_team_member_write',
      'guard_team_row',
      'guard_match_write',
    ]) {
      const body = fnBlock(trigger);
      expect(body, `${trigger}() must not take the gate`).not.toContain('pg_advisory');
      expect(body, `${trigger}() must not lock rows`).not.toContain('for update');
    }
  });
});
