import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  Availability,
  Group,
  Match,
  MatchResult,
  Player,
  Role,
  Session,
  SignUpInput,
  Snapshot,
  Team,
  TeamMember,
  VoteStatus,
  Week,
} from '../types';
import type { DataAdapter, PlayerPatch } from './types';

/**
 * Supabase adapter. Implements the same contract as the on-device adapter, so
 * the UI never talks to a specific backend.
 *
 * Requires supabase/migrations/0001_init.sql to be applied to the project:
 * it creates the tables, the RLS policies and the create_group/join_group RPCs.
 */

interface GroupRow {
  id: string;
  name: string;
  created_by: string;
  created_at: string;
}

interface PlayerRow {
  id: string;
  group_id: string;
  user_id: string | null;
  name: string;
  role: Role;
  active: boolean;
  created_at: string;
}

interface InvitationRow {
  id: string;
  group_id: string;
  code: string;
  role: Role;
  created_by: string;
  created_at: string;
  expires_at: string;
  used_by: string | null;
  used_at: string | null;
}

interface WeekRow {
  id: string;
  group_id: string;
  week_start: string;
  status: Week['status'];
  poll_opened_at: string;
  captains_set_at: string | null;
  frozen_at: string | null;
  completed_at: string | null;
}

interface AvailabilityRow {
  id: string;
  week_id: string;
  player_id: string;
  status: VoteStatus;
  updated_at: string;
  flagged: boolean;
  note: string | null;
}

interface TeamRow {
  id: string;
  week_id: string;
  captain_player_id: string;
  name: string;
  created_at: string;
}

interface TeamMemberRow {
  id: string;
  team_id: string;
  player_id: string;
  is_substitute: boolean;
  added_at: string;
}

interface MatchRow {
  id: string;
  group_id: string;
  week_id: string;
  team_a_id: string;
  team_b_id: string;
  status: Match['status'];
  result: MatchResult | null;
  scorer_player_id: string | null;
  played_on: string | null;
  created_at: string;
}

const mapPlayer = (row: PlayerRow): Player => ({
  id: row.id,
  groupId: row.group_id,
  userId: row.user_id,
  name: row.name,
  role: row.role,
  active: row.active,
  createdAt: row.created_at,
});

const mapWeek = (row: WeekRow): Week => ({
  id: row.id,
  groupId: row.group_id,
  weekStart: row.week_start,
  status: row.status,
  pollOpenedAt: row.poll_opened_at,
  captainsSetAt: row.captains_set_at,
  frozenAt: row.frozen_at,
  completedAt: row.completed_at,
});

const mapAvailability = (row: AvailabilityRow): Availability => ({
  id: row.id,
  weekId: row.week_id,
  playerId: row.player_id,
  status: row.status,
  updatedAt: row.updated_at,
  flagged: row.flagged,
  note: row.note,
});

const mapTeam = (row: TeamRow): Team => ({
  id: row.id,
  weekId: row.week_id,
  captainPlayerId: row.captain_player_id,
  name: row.name,
  createdAt: row.created_at,
});

const mapTeamMember = (row: TeamMemberRow): TeamMember => ({
  id: row.id,
  teamId: row.team_id,
  playerId: row.player_id,
  isSubstitute: row.is_substitute,
  addedAt: row.added_at,
});

const mapMatch = (row: MatchRow): Match => ({
  id: row.id,
  groupId: row.group_id,
  weekId: row.week_id,
  teamAId: row.team_a_id,
  teamBId: row.team_b_id,
  status: row.status,
  result: row.result,
  scorerPlayerId: row.scorer_player_id,
  playedOn: row.played_on,
  createdAt: row.created_at,
});

function fail(message: string, error: { message?: string } | null): never {
  throw new Error(error?.message ? `${message}: ${error.message}` : message);
}

export function createSupabaseAdapter(url: string, anonKey: string): DataAdapter {
  const client: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  let activeGroupId: string | null = null;

  async function toSession(user: {
    id: string;
    email?: string | null;
    user_metadata?: Record<string, unknown>;
  } | null): Promise<Session | null> {
    if (!user) return null;
    const email = user.email ?? '';
    const metaName = typeof user.user_metadata?.display_name === 'string'
      ? (user.user_metadata.display_name as string)
      : '';
    let displayName = metaName || email.split('@')[0] || 'Player';
    const { data } = await client.from('profiles').select('display_name').eq('id', user.id).maybeSingle();
    const profileName = (data as { display_name?: string } | null)?.display_name;
    if (profileName) displayName = profileName;
    return { userId: user.id, email, displayName };
  }

  async function currentGroupId(session: Session): Promise<string | null> {
    const { data } = await client
      .from('players')
      .select('group_id')
      .eq('user_id', session.userId)
      .limit(1);
    const rows = (data ?? []) as { group_id: string }[];
    return rows[0]?.group_id ?? null;
  }

  return {
    mode: 'supabase',
    label: 'Supabase connected',

    async getSession() {
      const { data } = await client.auth.getSession();
      return toSession(data.session?.user ?? null);
    },

    async signUp({ email, password, displayName }: SignUpInput) {
      const { data, error } = await client.auth.signUp({
        email: email.trim().toLowerCase(),
        password,
        options: { data: { display_name: displayName.trim() } },
      });
      if (error) fail('Could not create the account', error);
      if (!data.session) {
        throw new Error(
          'Account created. Confirm the email Supabase sent you, then sign in.',
        );
      }
      const session = await toSession(data.session.user);
      if (!session) throw new Error('Account created but the session was not returned.');
      return session;
    },

    async signIn({ email, password }) {
      const { data, error } = await client.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) fail('Sign in failed', error);
      const session = await toSession(data.user);
      if (!session) throw new Error('Sign in failed.');
      return session;
    },

    async signOut() {
      activeGroupId = null;
      await client.auth.signOut();
    },

    onAuthChange(callback) {
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        void toSession(session?.user ?? null).then(callback);
      });
      return () => data.subscription.unsubscribe();
    },

    async loadSnapshot(session) {
      const groupId = await currentGroupId(session);
      if (!groupId) return null;
      activeGroupId = groupId;

      const [groupRes, playersRes, invitesRes, weeksRes, matchesRes] = await Promise.all([
        client.from('groups').select('*').eq('id', groupId).single(),
        client.from('players').select('*').eq('group_id', groupId),
        client.from('invitations').select('*').eq('group_id', groupId).order('created_at', { ascending: false }),
        client.from('weeks').select('*').eq('group_id', groupId).order('week_start', { ascending: false }),
        client.from('matches').select('*').eq('group_id', groupId).order('created_at', { ascending: false }),
      ]);
      if (groupRes.error) fail('Could not load the group', groupRes.error);
      if (playersRes.error) fail('Could not load players', playersRes.error);
      if (weeksRes.error) fail('Could not load weeks', weeksRes.error);

      const groupRow = groupRes.data as GroupRow;
      const players = ((playersRes.data ?? []) as PlayerRow[]).map(mapPlayer);
      const weeks = ((weeksRes.data ?? []) as WeekRow[]).map(mapWeek);
      const weekIds = weeks.map((week) => week.id);

      let availability: Availability[] = [];
      let teams: Team[] = [];
      let teamMembers: TeamMember[] = [];

      if (weekIds.length > 0) {
        const [availabilityRes, teamsRes] = await Promise.all([
          client.from('availability').select('*').in('week_id', weekIds),
          client.from('teams').select('*').in('week_id', weekIds),
        ]);
        if (availabilityRes.error) fail('Could not load availability', availabilityRes.error);
        if (teamsRes.error) fail('Could not load teams', teamsRes.error);
        availability = ((availabilityRes.data ?? []) as AvailabilityRow[]).map(mapAvailability);
        teams = ((teamsRes.data ?? []) as TeamRow[]).map(mapTeam);
        const teamIds = teams.map((team) => team.id);
        if (teamIds.length > 0) {
          const membersRes = await client.from('team_members').select('*').in('team_id', teamIds);
          if (membersRes.error) fail('Could not load team members', membersRes.error);
          teamMembers = ((membersRes.data ?? []) as TeamMemberRow[]).map(mapTeamMember);
        }
      }

      const me = players.find((player) => player.userId === session.userId);
      if (!me) return null;

      const group: Group = {
        id: groupRow.id,
        name: groupRow.name,
        createdBy: groupRow.created_by,
        createdAt: groupRow.created_at,
      };

      const invitations = ((invitesRes.data ?? []) as InvitationRow[]).map((row) => ({
        id: row.id,
        groupId: row.group_id,
        code: row.code,
        role: row.role,
        createdBy: row.created_by,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        usedBy: row.used_by,
        usedAt: row.used_at,
      }));

      return {
        group,
        profile: { id: session.userId, email: session.email, displayName: session.displayName },
        me,
        players,
        invitations,
        weeks,
        availability,
        teams,
        teamMembers,
        matches: ((matchesRes.data ?? []) as MatchRow[]).map(mapMatch),
      } satisfies Snapshot;
    },

    subscribe(_session, onChange) {
      const groupId = activeGroupId;
      if (!groupId) return () => {};
      const channel = client.channel(`turf-xi:${groupId}`);
      const tables = ['players', 'weeks', 'availability', 'teams', 'team_members', 'matches', 'invitations'];
      for (const table of tables) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => onChange());
      }
      channel.subscribe();
      return () => {
        void client.removeChannel(channel);
      };
    },

    async createGroup(_session, name) {
      const { error } = await client.rpc('create_group', { p_name: name.trim() });
      if (error) fail('Could not create the group', error);
    },

    async renameGroup(_session, name) {
      // Only the name is writable, and only through the admin RPC: the groups
      // table is read-only for clients so ownership can never be reassigned.
      const { error } = await client.rpc('rename_group', { p_name: name.trim() });
      if (error) fail('Could not rename the group', error);
    },

    async createInvitation(_session, role) {
      const { data, error } = await client.rpc('create_invitation', { p_role: role });
      if (error) fail('Could not create the invitation', error);
      const row = data as InvitationRow;
      return {
        id: row.id,
        groupId: row.group_id,
        code: row.code,
        role: row.role,
        createdBy: row.created_by,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        usedBy: row.used_by,
        usedAt: row.used_at,
      };
    },

    async revokeInvitation(_session, invitationId) {
      const { error } = await client.rpc('revoke_invitation', {
        p_invitation_id: invitationId,
      });
      if (error) fail('Could not revoke the invitation', error);
    },

    async joinWithCode(_session, code) {
      const { error } = await client.rpc('join_group', {
        p_code: code.toUpperCase().replace(/[^A-Z0-9]/g, ''),
      });
      if (error) fail('Could not join the group', error);
    },

    async addPlayer(_session, name) {
      const { error } = await client.rpc('add_guest_player', { p_name: name.trim() });
      if (error) fail('Could not add the player', error);
    },

    async updatePlayer(_session, playerId, patch: PlayerPatch) {
      if (patch.name === undefined && patch.role === undefined && patch.active === undefined) {
        return;
      }
      // A name, role or active flag all feed the week workflow (the IN count,
      // captain eligibility, squad membership), so the database applies them
      // under the group lock and the mutable-week gates. group_id and user_id
      // are not parameters: a player can never be moved or relinked.
      const { error } = await client.rpc('update_player', {
        p_player_id: playerId,
        p_name: patch.name === undefined ? null : patch.name.trim(),
        p_role: patch.role ?? null,
        p_active: patch.active ?? null,
      });
      if (error) fail('Could not update the player', error);
    },

    async removePlayer(_session, playerId) {
      const { error } = await client.rpc('remove_player', { p_player_id: playerId });
      if (error) fail('Could not remove the player', error);
    },

    async openPoll(_session, weekStart) {
      // The week row is created inside a locked, admin-only RPC. A direct insert
      // could race a freeze or a captain assignment, so the client never writes
      // the weeks table itself.
      const { data, error } = await client.rpc('open_week', {
        p_week_start: weekStart,
      });
      if (error) fail('Could not open the poll', error);
      return mapWeek(data as WeekRow);
    },

    async setAvailability(_session, weekId, playerId, status) {
      // One locked call: the RPC re-checks the week status after taking the week
      // gate, so a vote cannot land while a freeze is in flight.
      const { error } = await client.rpc('set_availability', {
        p_week_id: weekId,
        p_player_id: playerId,
        p_status: status,
      });
      if (error) fail('Could not save the vote', error);
    },

    async resolveReview(_session, availabilityId, action) {
      const { error } = await client.rpc('resolve_availability_review', {
        p_availability_id: availabilityId,
        p_action: action,
      });
      if (error) fail('Could not resolve the review', error);
    },

    async assignCaptains(_session, weekId, captainPlayerIds) {
      const unique = Array.from(new Set(captainPlayerIds));
      if (unique.length !== 2) throw new Error('Pick exactly two different captains.');
      const { error } = await client.rpc('assign_captains', {
        p_week_id: weekId,
        p_captain_ids: unique,
      });
      if (error) fail('Could not assign the captains', error);
    },

    async clearCaptains(_session, weekId) {
      const { error } = await client.rpc('clear_captains', { p_week_id: weekId });
      if (error) fail('Could not reset the captains', error);
    },

    async addToTeam(_session, teamId, playerId) {
      const { error } = await client.rpc('add_team_member', {
        p_team_id: teamId,
        p_player_id: playerId,
      });
      if (error) fail('Could not add the player to the team', error);
    },

    async removeFromTeam(_session, memberId) {
      const { error } = await client.rpc('remove_team_member', { p_member_id: memberId });
      if (error) fail('Could not remove the player', error);
    },

    async setSubstitute(_session, memberId, isSubstitute) {
      const { error } = await client.rpc('set_team_substitute', {
        p_member_id: memberId,
        p_is_substitute: isSubstitute,
      });
      if (error) fail('Could not update the player', error);
    },

    async freezeWeek(_session, weekId) {
      // The database validates under the week gate: checking here first would
      // read stale rows and could pass a team set that changed a moment later.
      const { error } = await client.rpc('freeze_week', { p_week_id: weekId });
      if (error) fail('Could not confirm the teams', error);
    },

    async assignScorer(_session, matchId, playerId) {
      const { error } = await client.rpc('assign_scorer', {
        p_match_id: matchId,
        p_player_id: playerId,
      });
      if (error) fail('Could not assign the scorer', error);
    },

    async saveResult(_session, matchId, result) {
      // One atomic call: the result, the match completion, the week completion
      // and the review-flag reset all land together or not at all, and the
      // database enforces the scorer-only, frozen-week rules itself.
      const { error } = await client.rpc('save_match_result', {
        p_match_id: matchId,
        p_result: result,
      });
      if (error) fail('Could not save the result', error);
    },
  };
}
