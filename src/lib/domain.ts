import type {
  Availability,
  Match,
  MatchResult,
  Player,
  Role,
  Team,
  TeamMember,
  VoteStatus,
  Week,
} from './types';
import { firstName } from './format';

/** Team selection unlocks once this many players are IN. */
export const MIN_PLAYERS_TO_UNLOCK = 10;
/** Smallest legal fielded side. */
export const MIN_FIELDED_SIDE = 5;
/** Largest fielded side for a turf game. */
export const MAX_FIELDED_SIDE = 11;
/** Exactly two captains, two teams. */
export const CAPTAINS_REQUIRED = 2;

export interface VoteCounts {
  in: number;
  out: number;
  maybe: number;
  noVote: number;
  total: number;
}

export function activePlayers(players: Player[]): Player[] {
  return players.filter((player) => player.active);
}

export function countVotes(rows: Availability[], playerCount: number): VoteCounts {
  const counts: VoteCounts = { in: 0, out: 0, maybe: 0, noVote: 0, total: playerCount };
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.playerId)) continue;
    seen.add(row.playerId);
    counts[row.status] += 1;
  }
  counts.noVote = Math.max(0, playerCount - seen.size);
  return counts;
}

export function voteFor(rows: Availability[], playerId: string): VoteStatus | null {
  return rows.find((row) => row.playerId === playerId)?.status ?? null;
}

export function inPlayerIds(rows: Availability[]): string[] {
  return rows.filter((row) => row.status === 'in').map((row) => row.playerId);
}

export function teamsForWeek(teams: Team[], weekId: string | null | undefined): Team[] {
  if (!weekId) return [];
  return teams.filter((team) => team.weekId === weekId);
}

export function membersOf(teamMembers: TeamMember[], teamId: string): TeamMember[] {
  return teamMembers.filter((member) => member.teamId === teamId);
}

export function teamIdsOf(members: TeamMember[]): Set<string> {
  return new Set(members.map((member) => member.teamId));
}

export function isPollLocked(week: Week | null): boolean {
  return week ? week.status === 'frozen' || week.status === 'completed' : false;
}

export function currentWeek(weeks: Week[]): Week | null {
  if (weeks.length === 0) return null;
  return [...weeks].sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1))[0];
}

export interface SelectionState {
  unlocked: boolean;
  inCount: number;
  captains: number;
  reason: string;
}

export function selectionState(
  week: Week | null,
  teams: Team[],
  availability: Availability[],
): SelectionState {
  const weekTeams = teamsForWeek(teams, week?.id);
  const inCount = inPlayerIds(availability).length;
  const captains = weekTeams.length;

  if (!week) {
    return { unlocked: false, inCount, captains, reason: 'No poll is open yet.' };
  }
  if (captains < CAPTAINS_REQUIRED) {
    return {
      unlocked: false,
      inCount,
      captains,
      reason: 'Assign exactly two captains to unlock team selection.',
    };
  }
  if (inCount < MIN_PLAYERS_TO_UNLOCK) {
    const missing = MIN_PLAYERS_TO_UNLOCK - inCount;
    return {
      unlocked: false,
      inCount,
      captains,
      reason: `Selection unlocks at ${MIN_PLAYERS_TO_UNLOCK} IN — ${missing} more needed.`,
    };
  }
  return { unlocked: true, inCount, captains, reason: 'Team selection is open.' };
}

/** Team names come from the captain: "Ravi's XI". */
export function teamNameFor(captainName: string): string {
  const base = firstName(captainName).replace(/[^\p{L}\p{N} .'-]/gu, '').trim();
  const name = base.length > 0 ? base : 'Captain';
  return `${name}'s XI`;
}

export interface TeamSize {
  teamId: string;
  name: string;
  fielded: number;
  substitutes: number;
  total: number;
}

export function squadSizes(
  teams: Team[],
  teamMembers: TeamMember[],
  weekId: string | null | undefined,
): TeamSize[] {
  return teamsForWeek(teams, weekId).map((team) => {
    const members = membersOf(teamMembers, team.id);
    const substitutes = members.filter((member) => member.isSubstitute).length;
    return {
      teamId: team.id,
      name: team.name,
      fielded: members.length - substitutes,
      substitutes,
      total: members.length,
    };
  });
}

export interface TeamValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  sizes: TeamSize[];
}

export interface ValidateTeamsInput {
  teams: Team[];
  teamMembers: TeamMember[];
  inPlayerIds: string[];
  weekId: string | null | undefined;
  playerNames?: Record<string, string>;
}

export function validateTeams({
  teams,
  teamMembers,
  inPlayerIds,
  weekId,
  playerNames = {},
}: ValidateTeamsInput): TeamValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const weekTeams = teamsForWeek(teams, weekId);
  const sizes = squadSizes(teams, teamMembers, weekId);

  if (weekTeams.length !== CAPTAINS_REQUIRED) {
    errors.push(
      `Exactly ${CAPTAINS_REQUIRED} teams are required — currently ${weekTeams.length}.`,
    );
    return { ok: false, errors, warnings, sizes };
  }

  const membership = new Map<string, string[]>();
  for (const team of weekTeams) {
    for (const member of membersOf(teamMembers, team.id)) {
      const list = membership.get(member.playerId) ?? [];
      list.push(team.id);
      membership.set(member.playerId, list);
    }
  }
  for (const [playerId, teamIds] of membership) {
    if (teamIds.length > 1) {
      errors.push(`${playerNames[playerId] ?? 'A player'} is selected by both teams.`);
    }
  }

  for (const team of weekTeams) {
    const members = membersOf(teamMembers, team.id);
    const captain = members.find((member) => member.playerId === team.captainPlayerId);
    if (!captain) {
      errors.push(
        `${playerNames[team.captainPlayerId] ?? 'The captain'} must be in their own team.`,
      );
    } else if (captain.isSubstitute) {
      warnings.push(
        `${playerNames[team.captainPlayerId] ?? 'The captain'} is marked as a substitute.`,
      );
    }
  }

  const [first, second] = sizes;
  if (first && second) {
    if (first.fielded !== second.fielded) {
      errors.push(
        `Fielded players must be equal: ${first.name} ${first.fielded} vs ${second.name} ${second.fielded}.`,
      );
    }
    const smallest = Math.min(first.fielded, second.fielded);
    if (smallest < MIN_FIELDED_SIDE) {
      errors.push(`Each team needs at least ${MIN_FIELDED_SIDE} fielded players.`);
    }
    if (Math.max(first.fielded, second.fielded) > MAX_FIELDED_SIDE) {
      warnings.push(`A fielded XI above ${MAX_FIELDED_SIDE} players is unusual for turf cricket.`);
    }
  }

  const selected = new Set(membership.keys());
  const unassigned = inPlayerIds.filter((playerId) => !selected.has(playerId));
  if (unassigned.length > 0) {
    warnings.push(
      `${unassigned.length} player${unassigned.length === 1 ? '' : 's'} marked IN ${unassigned.length === 1 ? 'is' : 'are'} not in a team yet.`,
    );
  }

  return { ok: errors.length === 0, errors, warnings, sizes };
}

export function requiresReview(rows: Availability[]): Availability[] {
  return rows.filter((row) => row.flagged);
}

export interface NextAction {
  title: string;
  detail: string;
  to: string;
  cta: string;
  tone: 'primary' | 'warn' | 'neutral';
}

export interface NextActionInput {
  role: Role;
  week: Week | null;
  teams: Team[];
  availability: Availability[];
  match: Match | null;
  myVote: VoteStatus | null;
  reviewCount: number;
}

export function nextActionFor({
  role,
  week,
  teams,
  availability,
  match,
  myVote,
  reviewCount,
}: NextActionInput): NextAction {
  const isAdmin = role === 'admin';
  const isCaptain = role === 'captain';
  const isScorer = role === 'scorer';

  if (reviewCount > 0 && isAdmin) {
    return {
      title: 'Availability needs review',
      detail: `${reviewCount} selected player${reviewCount === 1 ? '' : 's'} changed to OUT. Confirm the replacement before the match.`,
      to: '/teams',
      cta: 'Review teams',
      tone: 'warn',
    };
  }

  if (!week) {
    return isAdmin
      ? {
          title: 'Open the weekly poll',
          detail: 'Monday: open the availability poll so the group can vote IN, OUT or MAYBE.',
          to: '/availability',
          cta: 'Open poll',
          tone: 'primary',
        }
      : {
          title: 'Waiting for the poll',
          detail: 'The admin has not opened this week’s availability poll yet.',
          to: '/availability',
          cta: 'View poll',
          tone: 'neutral',
        };
  }

  const state = selectionState(week, teams, availability);

  if (week.status === 'completed') {
    return {
      title: 'Week complete',
      detail: 'The result is saved. Check match history for past games.',
      to: '/history',
      cta: 'Match history',
      tone: 'neutral',
    };
  }

  if (week.status === 'frozen') {
    if (isScorer || isAdmin) {
      return {
        title: match?.status === 'completed' ? 'Result saved' : 'Saturday: score the match',
        detail:
          match?.status === 'completed'
            ? 'The match result is recorded. You can edit it from the match dashboard.'
            : 'Teams are frozen. Open the match dashboard to record the result.',
        to: '/match',
        cta: 'Match dashboard',
        tone: 'primary',
      };
    }
    return {
      title: 'Teams are confirmed',
      detail: 'Availability is frozen. Check your team before the match.',
      to: '/final-teams',
      cta: 'Final teams',
      tone: 'neutral',
    };
  }

  if (!state.unlocked) {
    if (state.captains < CAPTAINS_REQUIRED) {
      if (isAdmin) {
        return {
          title: 'Assign two captains',
          detail: `Tuesday: pick exactly two captains. ${state.inCount} player${state.inCount === 1 ? ' is' : 's are'} IN so far.`,
          to: '/captains',
          cta: 'Pick captains',
          tone: 'primary',
        };
      }
      return {
        title: myVote ? 'Poll is open' : 'Vote your availability',
        detail: myVote
          ? 'Your vote is saved. Captains will be announced soon.'
          : 'Mark yourself IN, OUT or MAYBE for this week.',
        to: '/availability',
        cta: myVote ? 'View poll' : 'Vote now',
        tone: myVote ? 'neutral' : 'primary',
      };
    }
    return isAdmin
      ? {
          title: 'Waiting for 10 IN',
          detail: `${state.inCount} of ${MIN_PLAYERS_TO_UNLOCK} players are IN. Selection unlocks automatically.`,
          to: '/availability',
          cta: 'View poll',
          tone: 'neutral',
        }
      : {
          title: 'Selection locked',
          detail: `${state.inCount} of ${MIN_PLAYERS_TO_UNLOCK} players are IN. Team selection unlocks at ${MIN_PLAYERS_TO_UNLOCK}.`,
          to: '/availability',
          cta: 'View poll',
          tone: 'neutral',
        };
  }

  if (isCaptain || isAdmin) {
    return {
      title: 'Select the teams',
      detail: 'Captains pick players manually. Keep the fielded sides equal; extras become substitutes.',
      to: '/teams',
      cta: 'Open team selection',
      tone: 'primary',
    };
  }

  return {
    title: 'Teams are being picked',
    detail: 'Captains are selecting their sides. You can still update your availability until Friday.',
    to: '/availability',
    cta: 'View poll',
    tone: 'neutral',
  };
}

export function matchForWeek(matches: Match[], weekId: string | null | undefined): Match | null {
  if (!weekId) return null;
  return matches.find((match) => match.weekId === weekId) ?? null;
}

export function oversText(overs: number): string {
  return Number.isInteger(overs) ? String(overs) : overs.toFixed(1);
}

export function inningsText(innings: { runs: number; wickets: number; overs: number }): string {
  return `${innings.runs}/${innings.wickets} (${oversText(innings.overs)})`;
}

export function summarizeResult(
  result: MatchResult,
  teams: Team[],
  playerNames: Record<string, string> = {},
): string {
  const teamA = teams.find((team) => team.id === result.teamAId);
  const teamB = teams.find((team) => team.id === result.teamBId);
  const a = inningsText(result.teamA);
  const b = inningsText(result.teamB);
  if (result.winnerTeamId === 'tie') {
    return `Tied — ${teamA?.name ?? 'Team A'} ${a}, ${teamB?.name ?? 'Team B'} ${b}`;
  }
  const winner = teams.find((team) => team.id === result.winnerTeamId);
  const loserId = result.winnerTeamId === result.teamAId ? result.teamBId : result.teamAId;
  const loser = teams.find((team) => team.id === loserId);
  const winnerScore = result.winnerTeamId === result.teamAId ? result.teamA : result.teamB;
  const loserScore = result.winnerTeamId === result.teamAId ? result.teamB : result.teamA;
  const margin = Math.abs(winnerScore.runs - loserScore.runs);
  const pom = result.playerOfMatchId ? playerNames[result.playerOfMatchId] : null;
  const base = `${winner?.name ?? 'Winner'} won by ${margin} run${margin === 1 ? '' : 's'}`;
  return pom ? `${base} · Player of the match: ${pom}` : `${base} · ${loser?.name ?? 'Loser'} ${b}`;
}

export function resultWinnerId(
  teamAId: string,
  teamBId: string,
  teamA: { runs: number },
  teamB: { runs: number },
): string | 'tie' {
  if (teamA.runs === teamB.runs) return 'tie';
  return teamA.runs > teamB.runs ? teamAId : teamBId;
}

export function canManageGroup(role: Role): boolean {
  return role === 'admin';
}

export function canScoreMatch(role: Role): boolean {
  return role === 'admin' || role === 'scorer';
}

export function canEditTeams(role: Role, week: Week | null): boolean {
  if (!week || week.status === 'frozen' || week.status === 'completed') return false;
  return role === 'admin' || role === 'captain';
}

export function canVote(role: Role, playerId: string, actingPlayerId: string, week: Week | null): boolean {
  if (!week || isPollLocked(week)) return false;
  return role === 'admin' || playerId === actingPlayerId;
}
