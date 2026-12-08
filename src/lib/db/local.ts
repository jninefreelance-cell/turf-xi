import type {
  Availability,
  Group,
  Invitation,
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
import { teamNameFor, validateTeams } from '../domain';
import { isoDate, mondayOf, parseISODate } from '../format';

const DB_KEY = 'turfxi.db.v1';
const SESSION_KEY = 'turfxi.session.v1';
const CHANNEL_NAME = 'turfxi.sync.v1';
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PBKDF2_ITERATIONS = 150_000;

interface LocalUser {
  id: string;
  email: string;
  displayName: string;
  salt: string;
  hash: string;
  createdAt: string;
}

interface LocalDB {
  version: 1;
  users: LocalUser[];
  groups: Group[];
  players: Player[];
  invitations: Invitation[];
  weeks: Week[];
  availability: Availability[];
  teams: Team[];
  teamMembers: TeamMember[];
  matches: Match[];
}

function emptyDB(): LocalDB {
  return {
    version: 1,
    users: [],
    groups: [],
    players: [],
    invitations: [],
    weeks: [],
    availability: [],
    teams: [],
    teamMembers: [],
    matches: [],
  };
}

const dataListeners = new Set<() => void>();
const authListeners = new Set<(session: Session | null) => void>();
let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = () => {
      for (const listener of dataListeners) listener();
    };
  }
  return channel;
}

function emitData() {
  for (const listener of dataListeners) listener();
  getChannel()?.postMessage({ type: 'changed' });
}

function readDB(): LocalDB {
  if (typeof localStorage === 'undefined') return emptyDB();
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (!raw) return emptyDB();
    const parsed = JSON.parse(raw) as Partial<LocalDB>;
    return { ...emptyDB(), ...parsed, version: 1 };
  } catch {
    return emptyDB();
  }
}

function writeDB(db: LocalDB) {
  localStorage.setItem(DB_KEY, JSON.stringify(db));
  emitData();
}

function uid(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function now(): string {
  return new Date().toISOString();
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

function randomCode(): string {
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure password hashing needs HTTPS. Open the app over https:// and try again.');
  }
  const key = await subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(salt),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    key,
    256,
  );
  return toBase64(new Uint8Array(bits));
}

function readSessionUserId(): string | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: string };
    return parsed.userId ?? null;
  } catch {
    return null;
  }
}

function writeSession(userId: string | null) {
  if (userId) localStorage.setItem(SESSION_KEY, JSON.stringify({ userId }));
  else localStorage.removeItem(SESSION_KEY);
  const session = currentSession();
  for (const listener of authListeners) listener(session);
}

function currentSession(): Session | null {
  const userId = readSessionUserId();
  if (!userId) return null;
  const user = readDB().users.find((candidate) => candidate.id === userId);
  if (!user) return null;
  return { userId: user.id, email: user.email, displayName: user.displayName };
}

interface Ctx {
  db: LocalDB;
  user: LocalUser;
  me: Player;
  groupId: string;
}

function context(session: Session): Ctx {
  const db = readDB();
  const user = db.users.find((candidate) => candidate.id === session.userId);
  if (!user) throw new Error('Your session expired. Please sign in again.');
  const memberships = db.players.filter((player) => player.userId === user.id);
  if (memberships.length === 0) throw new Error('You have not joined a group yet.');
  const groupIds = new Set(memberships.map((player) => player.groupId));
  const group = db.groups
    .filter((candidate) => groupIds.has(candidate.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (!group) throw new Error('Group not found.');
  const me = memberships.find((player) => player.groupId === group.id);
  if (!me) throw new Error('Player profile missing for this group.');
  return { db, user, me, groupId: group.id };
}

function requireAdmin(ctx: Ctx) {
  if (ctx.me.role !== 'admin') throw new Error('Only the group admin can do that.');
}

function mustWeek(ctx: Ctx, weekId: string): Week {
  const week = ctx.db.weeks.find((candidate) => candidate.id === weekId);
  if (!week || week.groupId !== ctx.groupId) throw new Error('Match week not found.');
  return week;
}

function mustPlayer(ctx: Ctx, playerId: string): Player {
  const player = ctx.db.players.find((candidate) => candidate.id === playerId);
  if (!player || player.groupId !== ctx.groupId) throw new Error('Player not found in this group.');
  return player;
}

function teamMembersForWeek(db: LocalDB, weekId: string): TeamMember[] {
  const teamIds = new Set(db.teams.filter((team) => team.weekId === weekId).map((team) => team.id));
  return db.teamMembers.filter((member) => teamIds.has(member.teamId));
}

export const localAdapter: DataAdapter = {
  mode: 'local',
  label: 'On-device mode',

  async getSession() {
    return currentSession();
  },

  async signUp({ email, password, displayName }: SignUpInput) {
    const normalized = normalizeEmail(email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new Error('Enter a valid email address.');
    }
    if (password.length < 6) throw new Error('Use a password with at least 6 characters.');
    const name = displayName.trim();
    if (name.length < 2) throw new Error('Enter your name.');

    const db = readDB();
    if (db.users.some((user) => user.email === normalized)) {
      throw new Error('That email is already registered. Sign in instead.');
    }
    const salt = `${uid()}${uid()}`;
    const hash = await hashPassword(password, salt);
    const user: LocalUser = {
      id: uid(),
      email: normalized,
      displayName: name,
      salt,
      hash,
      createdAt: now(),
    };
    db.users.push(user);
    writeDB(db);
    writeSession(user.id);
    return { userId: user.id, email: user.email, displayName: user.displayName };
  },

  async signIn({ email, password }) {
    const normalized = normalizeEmail(email);
    const db = readDB();
    const user = db.users.find((candidate) => candidate.email === normalized);
    if (!user) throw new Error('No account found for that email.');
    const hash = await hashPassword(password, user.salt);
    if (hash !== user.hash) throw new Error('Wrong password.');
    writeSession(user.id);
    return { userId: user.id, email: user.email, displayName: user.displayName };
  },

  async signOut() {
    writeSession(null);
  },

  onAuthChange(callback) {
    authListeners.add(callback);
    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_KEY) callback(currentSession());
    };
    window.addEventListener('storage', onStorage);
    return () => {
      authListeners.delete(callback);
      window.removeEventListener('storage', onStorage);
    };
  },

  async loadSnapshot(session) {
    const db = readDB();
    const user = db.users.find((candidate) => candidate.id === session.userId);
    if (!user) return null;
    const memberships = db.players.filter((player) => player.userId === user.id);
    if (memberships.length === 0) return null;
    const groupIds = new Set(memberships.map((player) => player.groupId));
    const group = db.groups
      .filter((candidate) => groupIds.has(candidate.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!group) return null;
    const me = memberships.find((player) => player.groupId === group.id);
    if (!me) return null;

    const players = db.players.filter((player) => player.groupId === group.id);
    const playerIds = new Set(players.map((player) => player.id));
    const weeks = db.weeks
      .filter((week) => week.groupId === group.id)
      .sort((a, b) => b.weekStart.localeCompare(a.weekStart));
    const weekIds = new Set(weeks.map((week) => week.id));
    const teams = db.teams.filter((team) => weekIds.has(team.weekId));
    const teamIds = new Set(teams.map((team) => team.id));

    return {
      group,
      profile: { id: user.id, email: user.email, displayName: user.displayName },
      me,
      players,
      invitations: db.invitations
        .filter((invitation) => invitation.groupId === group.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      weeks,
      availability: db.availability.filter(
        (row) => weekIds.has(row.weekId) && playerIds.has(row.playerId),
      ),
      teams,
      teamMembers: db.teamMembers.filter((member) => teamIds.has(member.teamId)),
      matches: db.matches
        .filter((match) => match.groupId === group.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    } satisfies Snapshot;
  },

  subscribe(_session, onChange) {
    dataListeners.add(onChange);
    const onStorage = (event: StorageEvent) => {
      if (event.key === DB_KEY) onChange();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      dataListeners.delete(onChange);
      window.removeEventListener('storage', onStorage);
    };
  },

  async createGroup(session, name) {
    const db = readDB();
    const user = db.users.find((candidate) => candidate.id === session.userId);
    if (!user) throw new Error('Your session expired. Please sign in again.');
    const trimmed = name.trim();
    if (trimmed.length < 2) throw new Error('Give your group a name.');
    const group: Group = { id: uid(), name: trimmed, createdBy: user.id, createdAt: now() };
    db.groups.push(group);
    db.players.push({
      id: uid(),
      groupId: group.id,
      userId: user.id,
      name: user.displayName,
      role: 'admin',
      active: true,
      createdAt: now(),
    });
    writeDB(db);
  },

  async renameGroup(session, name) {
    const ctx = context(session);
    requireAdmin(ctx);
    const trimmed = name.trim();
    if (trimmed.length < 2) throw new Error('Give your group a name.');
    const group = ctx.db.groups.find((candidate) => candidate.id === ctx.groupId);
    if (!group) throw new Error('Group not found.');
    group.name = trimmed;
    writeDB(ctx.db);
  },

  async createInvitation(session, role) {
    const ctx = context(session);
    requireAdmin(ctx);
    let code = randomCode();
    while (ctx.db.invitations.some((invitation) => invitation.code === code)) code = randomCode();
    const invitation: Invitation = {
      id: uid(),
      groupId: ctx.groupId,
      code,
      role,
      createdBy: ctx.user.id,
      createdAt: now(),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
      usedBy: null,
      usedAt: null,
    };
    ctx.db.invitations.push(invitation);
    writeDB(ctx.db);
    return invitation;
  },

  async revokeInvitation(session, invitationId) {
    const ctx = context(session);
    requireAdmin(ctx);
    ctx.db.invitations = ctx.db.invitations.filter(
      (invitation) => invitation.id !== invitationId || invitation.groupId !== ctx.groupId,
    );
    writeDB(ctx.db);
  },

  async joinWithCode(session, rawCode) {
    const db = readDB();
    const user = db.users.find((candidate) => candidate.id === session.userId);
    if (!user) throw new Error('Your session expired. Please sign in again.');
    const code = normalizeCode(rawCode);
    if (code.length < 4) throw new Error('Enter the invitation code.');
    const invitation = db.invitations.find((candidate) => candidate.code === code);
    if (!invitation) throw new Error('That invitation code is not valid.');
    if (invitation.usedBy) throw new Error('That invitation has already been used.');
    if (new Date(invitation.expiresAt).getTime() < Date.now()) {
      throw new Error('That invitation has expired. Ask the admin for a new one.');
    }
    if (db.players.some((player) => player.groupId === invitation.groupId && player.userId === user.id)) {
      throw new Error('You are already in this group.');
    }
    db.players.push({
      id: uid(),
      groupId: invitation.groupId,
      userId: user.id,
      name: user.displayName,
      role: invitation.role,
      active: true,
      createdAt: now(),
    });
    invitation.usedBy = user.id;
    invitation.usedAt = now();
    writeDB(db);
  },

  async addPlayer(session, name) {
    const ctx = context(session);
    requireAdmin(ctx);
    const trimmed = name.trim();
    if (trimmed.length < 2) throw new Error('Enter the player name.');
    ctx.db.players.push({
      id: uid(),
      groupId: ctx.groupId,
      userId: null,
      name: trimmed,
      role: 'player',
      active: true,
      createdAt: now(),
    });
    writeDB(ctx.db);
  },

  async updatePlayer(session, playerId, patch: PlayerPatch) {
    const ctx = context(session);
    requireAdmin(ctx);
    const player = mustPlayer(ctx, playerId);
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (trimmed.length < 2) throw new Error('Enter the player name.');
      player.name = trimmed;
    }
    if (patch.role !== undefined) player.role = patch.role;
    if (patch.active !== undefined) {
      if (!patch.active && player.id === ctx.me.id) {
        throw new Error('You cannot deactivate your own admin entry.');
      }
      player.active = patch.active;
    }
    writeDB(ctx.db);
  },

  async removePlayer(session, playerId) {
    const ctx = context(session);
    requireAdmin(ctx);
    const player = mustPlayer(ctx, playerId);
    if (player.id === ctx.me.id) throw new Error('You cannot remove your own admin entry.');
    const weekIds = new Set(
      ctx.db.weeks.filter((week) => week.groupId === ctx.groupId).map((week) => week.id),
    );
    const teamIds = new Set(
      ctx.db.teams.filter((team) => weekIds.has(team.weekId)).map((team) => team.id),
    );
    ctx.db.teamMembers = ctx.db.teamMembers.filter((member) => member.playerId !== player.id);
    ctx.db.availability = ctx.db.availability.filter((row) => row.playerId !== player.id);
    ctx.db.teams = ctx.db.teams.filter(
      (team) => !(teamIds.has(team.id) && team.captainPlayerId === player.id),
    );
    ctx.db.players = ctx.db.players.filter((candidate) => candidate.id !== player.id);
    writeDB(ctx.db);
  },

  async openPoll(session, weekStart) {
    const ctx = context(session);
    requireAdmin(ctx);
    const monday = mondayOf(parseISODate(weekStart));
    const existing = ctx.db.weeks.find(
      (week) => week.groupId === ctx.groupId && week.weekStart === monday,
    );
    if (existing) return existing;
    const week: Week = {
      id: uid(),
      groupId: ctx.groupId,
      weekStart: monday,
      status: 'poll_open',
      pollOpenedAt: now(),
      captainsSetAt: null,
      frozenAt: null,
      completedAt: null,
    };
    ctx.db.weeks.push(week);
    writeDB(ctx.db);
    return week;
  },

  async setAvailability(session, weekId, playerId, status: VoteStatus) {
    const ctx = context(session);
    const week = mustWeek(ctx, weekId);
    if (week.status === 'frozen' || week.status === 'completed') {
      throw new Error('Availability is frozen for this week. Ask the admin to reopen it.');
    }
    const player = mustPlayer(ctx, playerId);
    if (player.userId !== ctx.user.id && ctx.me.role !== 'admin') {
      throw new Error('You can only change your own availability.');
    }
    const selected = teamMembersForWeek(ctx.db, week.id).some(
      (member) => member.playerId === playerId,
    );
    const existing = ctx.db.availability.find(
      (row) => row.weekId === week.id && row.playerId === playerId,
    );
    const flagged = status === 'out' && selected;
    if (existing) {
      existing.status = status;
      existing.updatedAt = now();
      existing.flagged = flagged;
    } else {
      ctx.db.availability.push({
        id: uid(),
        weekId: week.id,
        playerId,
        status,
        updatedAt: now(),
        flagged,
        note: null,
      });
    }
    writeDB(ctx.db);
  },

  async resolveReview(session, availabilityId, action) {
    const ctx = context(session);
    requireAdmin(ctx);
    const row = ctx.db.availability.find((candidate) => candidate.id === availabilityId);
    if (!row) throw new Error('Review item not found.');
    if (action === 'remove') {
      const teamIds = new Set(
        ctx.db.teams.filter((team) => team.weekId === row.weekId).map((team) => team.id),
      );
      ctx.db.teamMembers = ctx.db.teamMembers.filter(
        (member) => !(teamIds.has(member.teamId) && member.playerId === row.playerId),
      );
    }
    row.flagged = false;
    writeDB(ctx.db);
  },

  async assignCaptains(session, weekId, captainPlayerIds) {
    const ctx = context(session);
    requireAdmin(ctx);
    const week = mustWeek(ctx, weekId);
    if (week.status === 'frozen' || week.status === 'completed') {
      throw new Error('Teams are already confirmed for this week.');
    }
    const unique = Array.from(new Set(captainPlayerIds));
    if (unique.length !== 2) throw new Error('Pick exactly two different captains.');
    const captains = unique.map((id) => mustPlayer(ctx, id));

    const oldTeamIds = new Set(
      ctx.db.teams.filter((team) => team.weekId === week.id).map((team) => team.id),
    );
    ctx.db.teams = ctx.db.teams.filter((team) => team.weekId !== week.id);
    ctx.db.teamMembers = ctx.db.teamMembers.filter((member) => !oldTeamIds.has(member.teamId));

    const names = captains.map((captain) => teamNameFor(captain.name));
    if (names[0] === names[1]) names[1] = `${captains[1].name}'s XI`;

    captains.forEach((captain, index) => {
      const team: Team = {
        id: uid(),
        weekId: week.id,
        captainPlayerId: captain.id,
        name: names[index],
        createdAt: now(),
      };
      ctx.db.teams.push(team);
      ctx.db.teamMembers.push({
        id: uid(),
        teamId: team.id,
        playerId: captain.id,
        isSubstitute: false,
        addedAt: now(),
      });
    });

    week.status = 'captains_set';
    week.captainsSetAt = now();
    writeDB(ctx.db);
  },

  async clearCaptains(session, weekId) {
    const ctx = context(session);
    requireAdmin(ctx);
    const week = mustWeek(ctx, weekId);
    if (week.status === 'frozen' || week.status === 'completed') {
      throw new Error('Teams are confirmed. They cannot be reset.');
    }
    const teamIds = new Set(
      ctx.db.teams.filter((team) => team.weekId === week.id).map((team) => team.id),
    );
    ctx.db.teams = ctx.db.teams.filter((team) => team.weekId !== week.id);
    ctx.db.teamMembers = ctx.db.teamMembers.filter((member) => !teamIds.has(member.teamId));
    week.status = 'poll_open';
    week.captainsSetAt = null;
    writeDB(ctx.db);
  },

  async addToTeam(session, teamId, playerId) {
    const ctx = context(session);
    const team = ctx.db.teams.find((candidate) => candidate.id === teamId);
    if (!team) throw new Error('Team not found.');
    const week = mustWeek(ctx, team.weekId);
    if (week.status === 'frozen' || week.status === 'completed') {
      throw new Error('Teams are confirmed — editing is locked.');
    }
    if (ctx.me.role !== 'admin' && team.captainPlayerId !== ctx.me.id) {
      throw new Error('Only this team’s captain or the admin can edit this team.');
    }
    const player = mustPlayer(ctx, playerId);
    const weekTeamIds = new Set(
      ctx.db.teams.filter((candidate) => candidate.weekId === week.id).map((candidate) => candidate.id),
    );
    const inOtherTeam = ctx.db.teamMembers.some(
      (member) =>
        weekTeamIds.has(member.teamId) && member.teamId !== team.id && member.playerId === playerId,
    );
    if (inOtherTeam) throw new Error(`${player.name} is already selected by the other team.`);
    const already = ctx.db.teamMembers.some(
      (member) => member.teamId === team.id && member.playerId === playerId,
    );
    if (already) return;
    ctx.db.teamMembers.push({
      id: uid(),
      teamId: team.id,
      playerId,
      isSubstitute: false,
      addedAt: now(),
    });
    writeDB(ctx.db);
  },

  async removeFromTeam(session, memberId) {
    const ctx = context(session);
    const member = ctx.db.teamMembers.find((candidate) => candidate.id === memberId);
    if (!member) throw new Error('Player is not in this team.');
    const team = ctx.db.teams.find((candidate) => candidate.id === member.teamId);
    if (!team) throw new Error('Team not found.');
    const week = mustWeek(ctx, team.weekId);
    if (week.status === 'frozen' || week.status === 'completed') {
      throw new Error('Teams are confirmed — editing is locked.');
    }
    if (ctx.me.role !== 'admin' && team.captainPlayerId !== ctx.me.id) {
      throw new Error('Only this team’s captain or the admin can edit this team.');
    }
    if (member.playerId === team.captainPlayerId) {
      throw new Error('The captain must stay in their own team.');
    }
    ctx.db.teamMembers = ctx.db.teamMembers.filter((candidate) => candidate.id !== memberId);
    writeDB(ctx.db);
  },

  async setSubstitute(session, memberId, isSubstitute) {
    const ctx = context(session);
    const member = ctx.db.teamMembers.find((candidate) => candidate.id === memberId);
    if (!member) throw new Error('Player is not in this team.');
    const team = ctx.db.teams.find((candidate) => candidate.id === member.teamId);
    if (!team) throw new Error('Team not found.');
    const week = mustWeek(ctx, team.weekId);
    if (week.status === 'frozen' || week.status === 'completed') {
      throw new Error('Teams are confirmed — editing is locked.');
    }
    if (ctx.me.role !== 'admin' && team.captainPlayerId !== ctx.me.id) {
      throw new Error('Only this team’s captain or the admin can edit this team.');
    }
    if (isSubstitute && member.playerId === team.captainPlayerId) {
      throw new Error('The captain cannot be a substitute.');
    }
    member.isSubstitute = isSubstitute;
    writeDB(ctx.db);
  },

  async freezeWeek(session, weekId) {
    const ctx = context(session);
    requireAdmin(ctx);
    const week = mustWeek(ctx, weekId);
    if (week.status === 'completed') throw new Error('This week is already completed.');
    const weekTeams = ctx.db.teams.filter((team) => team.weekId === week.id);
    const weekMembers = teamMembersForWeek(ctx.db, week.id);
    const inIds = ctx.db.availability
      .filter((row) => row.weekId === week.id && row.status === 'in')
      .map((row) => row.playerId);
    const playerNames: Record<string, string> = {};
    for (const player of ctx.db.players) {
      if (player.groupId === ctx.groupId) playerNames[player.id] = player.name;
    }
    const validation = validateTeams({
      teams: weekTeams,
      teamMembers: weekMembers,
      inPlayerIds: inIds,
      weekId: week.id,
      playerNames,
    });
    if (!validation.ok) throw new Error(validation.errors[0]);

    week.status = 'frozen';
    week.frozenAt = now();

    if (!ctx.db.matches.some((match) => match.weekId === week.id)) {
      const scorer = ctx.db.players.find(
        (player) => player.groupId === ctx.groupId && player.role === 'scorer' && player.active,
      );
      ctx.db.matches.push({
        id: uid(),
        groupId: ctx.groupId,
        weekId: week.id,
        teamAId: weekTeams[0].id,
        teamBId: weekTeams[1].id,
        status: 'scheduled',
        result: null,
        scorerPlayerId: scorer?.id ?? null,
        playedOn: null,
        createdAt: now(),
      });
    }
    writeDB(ctx.db);
  },

  async assignScorer(session, matchId, playerId) {
    const ctx = context(session);
    requireAdmin(ctx);
    const match = ctx.db.matches.find((candidate) => candidate.id === matchId);
    if (!match || match.groupId !== ctx.groupId) throw new Error('Match not found.');
    if (playerId) mustPlayer(ctx, playerId);
    match.scorerPlayerId = playerId;
    writeDB(ctx.db);
  },

  async saveResult(session, matchId, result: MatchResult) {
    const ctx = context(session);
    const match = ctx.db.matches.find((candidate) => candidate.id === matchId);
    if (!match || match.groupId !== ctx.groupId) throw new Error('Match not found.');
    if (ctx.me.role !== 'admin' && ctx.me.role !== 'scorer') {
      throw new Error('Only the admin or the scorer can save the result.');
    }
    for (const innings of [result.teamA, result.teamB]) {
      if (
        !Number.isFinite(innings.runs) ||
        !Number.isFinite(innings.wickets) ||
        !Number.isFinite(innings.overs) ||
        innings.runs < 0 ||
        innings.wickets < 0 ||
        innings.wickets > 10 ||
        innings.overs < 0
      ) {
        throw new Error('Check the scores: wickets must be 0–10 and all numbers positive.');
      }
    }
    match.result = result;
    match.status = 'completed';
    match.playedOn = isoDate(new Date());
    const week = ctx.db.weeks.find((candidate) => candidate.id === match.weekId);
    if (week) {
      week.status = 'completed';
      week.completedAt = now();
      for (const row of ctx.db.availability) {
        if (row.weekId === week.id) row.flagged = false;
      }
    }
    writeDB(ctx.db);
  },
};

/** Clears the on-device store. Used by the admin settings screen. */
export function resetLocalData() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(DB_KEY);
  localStorage.removeItem(SESSION_KEY);
  emitData();
  for (const listener of authListeners) listener(null);
}
