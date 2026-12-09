import { describe, expect, it } from 'vitest';
import migrationSql from '../../supabase/migrations/0001_init.sql?raw';
import adapterSource from './db/supabase.ts?raw';
import typeSource from './types.ts?raw';
import adminSource from '../screens/Admin.tsx?raw';
import matchSource from '../screens/Match.tsx?raw';

/**
 * App <-> migration compatibility contract.
 *
 * These are static checks over the real migration and the real adapter source.
 * They do not execute SQL and they do not prove runtime behaviour: they prove
 * that every table, column, RPC name, parameter name/type and returned field the
 * app depends on exists in supabase/migrations/0001_init.sql with the shape the
 * adapter expects, and that the app never offers an action an RPC always
 * rejects. Renaming anything on either side fails this file.
 */

/** Row interfaces in the adapter and the table each one maps. */
const ROW_INTERFACES: Record<string, string> = {
  GroupRow: 'groups',
  PlayerRow: 'players',
  InvitationRow: 'invitations',
  WeekRow: 'weeks',
  AvailabilityRow: 'availability',
  TeamRow: 'teams',
  TeamMemberRow: 'team_members',
  MatchRow: 'matches',
};

const COLUMN_TYPE =
  '(?:uuid|text|boolean|timestamptz|timestamp with time zone|date|jsonb|integer|smallint|bigint|numeric)';

/** Raw `create table` block for a public table. */
function tableBlock(table: string): string {
  const start = migrationSql.search(
    new RegExp(`create table (?:if not exists )?public\\.${table}\\s*\\(`),
  );
  expect(start, `table public.${table} is missing from the migration`).toBeGreaterThan(-1);
  const end = migrationSql.indexOf('\n);', start);
  expect(end, `table public.${table} is not closed with );`).toBeGreaterThan(start);
  return migrationSql.slice(start, end);
}

function tableColumns(table: string): string[] {
  return Array.from(
    tableBlock(table).matchAll(
      new RegExp(`^\\s{2}([a-z_][a-z0-9_]*)\\s+${COLUMN_TYPE}\\b`, 'gm'),
    ),
  ).map((match) => match[1]);
}

/** Literals of a `check (column in (...))` constraint inside one table. */
function tableLiterals(table: string, column: string): string[] {
  const match = tableBlock(table).match(new RegExp(`${column} in \\(([^)]*)\\)`));
  expect(match, `${table}.${column} has no in (...) check constraint`).not.toBeNull();
  return Array.from((match as RegExpMatchArray)[1].matchAll(/'([a-z_]+)'/g))
    .map((literal) => literal[1])
    .sort();
}

/** Raw `create or replace function public.<name>(...)` block. */
function functionBlock(name: string): string {
  const start = migrationSql.indexOf(`create or replace function public.${name}(`);
  expect(start, `function public.${name}() is missing from the migration`).toBeGreaterThan(-1);
  const end = migrationSql.indexOf('\n$$;', start);
  expect(end, `function public.${name}() is not closed with $$;`).toBeGreaterThan(start);
  return migrationSql.slice(start, end);
}

function signature(name: string): string {
  const block = functionBlock(name);
  const returnsAt = block.indexOf('\nreturns');
  expect(returnsAt, `function public.${name}() has no returns clause`).toBeGreaterThan(-1);
  return block.slice(0, returnsAt);
}

/** Declared parameters with their SQL types and whether they have a default. */
function sqlParamDecls(name: string): { param: string; type: string; hasDefault: boolean }[] {
  return Array.from(
    signature(name).matchAll(/(p_[a-z0-9_]+)\s+([a-z_]+(?:\[\])?)([^,\n)]*)/g),
  ).map((match) => ({
    param: match[1],
    type: match[2],
    hasDefault: /default/i.test(match[3]),
  }));
}

function sqlParamType(name: string, param: string): string | undefined {
  return sqlParamDecls(name).find((decl) => decl.param === param)?.type;
}

/** Every `client.rpc('<name>', { ... })` call in the adapter. */
const rpcCalls = Array.from(
  adapterSource.matchAll(/client\.rpc\(\s*'([a-z0-9_]+)'\s*,\s*\{([\s\S]*?)\}\s*\)/g),
).map((match) => ({
  name: match[1],
  params: Array.from(new Set(match[2].match(/p_[a-z0-9_]+/g) ?? [])),
}));

function rowFields(rowInterface: string): string[] {
  const match = adapterSource.match(new RegExp(`interface ${rowInterface} \\{([\\s\\S]*?)\\n\\}`));
  expect(match, `interface ${rowInterface} is missing from the adapter`).not.toBeNull();
  return Array.from(
    (match as RegExpMatchArray)[1].matchAll(/^\s{2}([a-z_][a-z0-9_]*)\s*:/gm),
  ).map((field) => field[1]);
}

function tsUnion(name: string): string[] {
  const match = typeSource.match(new RegExp(`export type ${name} = ([^;]+);`));
  expect(match, `type ${name} is missing from src/lib/types.ts`).not.toBeNull();
  return Array.from((match as RegExpMatchArray)[1].matchAll(/'([a-z_]+)'/g))
    .map((literal) => literal[1])
    .sort();
}

describe('app <-> migration compatibility', () => {
  it('calls only RPCs that exist, with parameters the migration declares', () => {
    expect(rpcCalls.length).toBeGreaterThanOrEqual(19);

    for (const call of rpcCalls) {
      const declared = sqlParamDecls(call.name).map((decl) => decl.param);

      // Every value the adapter sends must be a declared parameter.
      for (const param of call.params) {
        expect(declared, `${call.name}() has no parameter ${param}`).toContain(param);
      }

      // Every parameter the caller must supply (no default) must be sent.
      for (const decl of sqlParamDecls(call.name)) {
        if (!decl.hasDefault) {
          expect(call.params, `${call.name}() is called without ${decl.param}`).toContain(
            decl.param,
          );
        }
      }
    }
  });

  it('declares the parameter types the adapter sends', () => {
    // These pair a typed value in the adapter with the SQL parameter it fills.
    expect(sqlParamType('assign_captains', 'p_captain_ids')).toBe('uuid[]');
    expect(sqlParamType('save_match_result', 'p_result')).toBe('jsonb');
    expect(sqlParamType('open_week', 'p_week_start')).toBe('date');
    expect(sqlParamType('set_availability', 'p_status')).toBe('text');
    expect(sqlParamType('update_player', 'p_active')).toBe('boolean');
    expect(sqlParamType('set_team_substitute', 'p_is_substitute')).toBe('boolean');
    expect(sqlParamType('assign_scorer', 'p_player_id')).toBe('uuid');
    expect(sqlParamType('join_group', 'p_code')).toBe('text');
  });

  it('reads only tables that exist', () => {
    const tablesRead = new Set(
      Array.from(adapterSource.matchAll(/client\.from\('([a-z0-9_]+)'\)/g)).map(
        (match) => match[1],
      ),
    );

    expect(tablesRead.size).toBeGreaterThanOrEqual(8);
    for (const table of tablesRead) {
      expect(tableColumns(table).length, `public.${table} has no readable columns`).toBeGreaterThan(
        0,
      );
    }
  });

  it('maps every adapter row field to a real column', () => {
    for (const [rowInterface, table] of Object.entries(ROW_INTERFACES)) {
      const columns = tableColumns(table);
      const fields = rowFields(rowInterface);

      expect(fields.length, `${rowInterface} declares no fields`).toBeGreaterThan(0);
      for (const field of fields) {
        expect(columns, `public.${table} is missing column ${field} used by ${rowInterface}`).toContain(
          field,
        );
      }
    }
  });

  it('keeps the status and role domains identical to the app types', () => {
    expect(tableLiterals('players', 'role')).toEqual(tsUnion('Role'));
    expect(tableLiterals('weeks', 'status')).toEqual(tsUnion('WeekStatus'));
    expect(tableLiterals('availability', 'status')).toEqual(tsUnion('VoteStatus'));
    expect(tableLiterals('matches', 'status')).toEqual(tsUnion('MatchStatus'));

    // An invitation can never grant admin.
    const inviteRoles = tableLiterals('invitations', 'role');
    expect(inviteRoles).toEqual(['captain', 'player', 'scorer']);
    expect(inviteRoles).not.toContain('admin');
  });

  it('returns the row shapes the adapter maps', () => {
    // open_week() returns a week row; create_invitation() returns an invitation.
    expect(functionBlock('open_week')).toMatch(/returns public\.weeks\b/);
    expect(functionBlock('create_invitation')).toMatch(/returns public\.invitations\b/);
    expect(functionBlock('create_group')).toMatch(/returns uuid\b/);
    expect(functionBlock('join_group')).toMatch(/returns uuid\b/);
  });

  it('never offers a roster action the RPC rejects', () => {
    // update_player() refuses any role but 'player' for a roster-only entry, so
    // the role picker must be gated on the player having a login.
    expect(functionBlock('update_player')).toMatch(/guest player cannot be given a role/i);
    expect(adminSource).toMatch(/isAdmin && player\.userId \?/);
    expect(adminSource).not.toMatch(/isAdmin \? \(\s*<div className="row"[^>]*>\s*<Select\s+value=\{player\.role\}/);
  });

  it('never offers a scorer edit on a completed match', () => {
    // assign_scorer() rejects a completed week, so the picker is gated.
    expect(functionBlock('assign_scorer')).toMatch(/already completed/i);
    expect(matchSource).toMatch(/isAdmin && match\.status !== 'completed' \?/);
  });
});
