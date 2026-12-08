export type Role = 'admin' | 'captain' | 'player' | 'scorer';
export type VoteStatus = 'in' | 'out' | 'maybe';
export type WeekStatus = 'poll_open' | 'captains_set' | 'frozen' | 'completed';
export type MatchStatus = 'scheduled' | 'completed';

export interface Profile {
  id: string;
  email: string;
  displayName: string;
}

export interface Group {
  id: string;
  name: string;
  createdAt: string;
  createdBy: string;
}

export interface Player {
  id: string;
  groupId: string;
  /** Null for roster entries an admin manages (players without an account). */
  userId: string | null;
  name: string;
  role: Role;
  active: boolean;
  createdAt: string;
}

export interface Invitation {
  id: string;
  groupId: string;
  code: string;
  role: Role;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedBy: string | null;
  usedAt: string | null;
}

export interface Week {
  id: string;
  groupId: string;
  /** ISO date (yyyy-mm-dd) of the Monday that starts the week. */
  weekStart: string;
  status: WeekStatus;
  pollOpenedAt: string;
  captainsSetAt: string | null;
  frozenAt: string | null;
  completedAt: string | null;
}

export interface Availability {
  id: string;
  weekId: string;
  playerId: string;
  status: VoteStatus;
  updatedAt: string;
  /** True when a selected player switched to OUT after being picked. */
  flagged: boolean;
  note: string | null;
}

export interface Team {
  id: string;
  weekId: string;
  captainPlayerId: string;
  name: string;
  createdAt: string;
}

export interface TeamMember {
  id: string;
  teamId: string;
  playerId: string;
  isSubstitute: boolean;
  addedAt: string;
}

export interface Innings {
  runs: number;
  wickets: number;
  overs: number;
}

export interface MatchResult {
  teamAId: string;
  teamBId: string;
  teamA: Innings;
  teamB: Innings;
  winnerTeamId: string | 'tie';
  playerOfMatchId: string | null;
  notes: string;
}

export interface Match {
  id: string;
  groupId: string;
  weekId: string;
  teamAId: string;
  teamBId: string;
  status: MatchStatus;
  result: MatchResult | null;
  scorerPlayerId: string | null;
  playedOn: string | null;
  createdAt: string;
}

export interface Session {
  userId: string;
  email: string;
  displayName: string;
}

export interface Snapshot {
  group: Group;
  profile: Profile;
  me: Player;
  players: Player[];
  invitations: Invitation[];
  weeks: Week[];
  availability: Availability[];
  teams: Team[];
  teamMembers: TeamMember[];
  matches: Match[];
}

export interface SignUpInput {
  email: string;
  password: string;
  displayName: string;
}
