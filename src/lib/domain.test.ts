import { describe, expect, it } from 'vitest';
import {
  MIN_FIELDED_SIDE,
  MIN_PLAYERS_TO_UNLOCK,
  canEditTeams,
  canVote,
  countVotes,
  inPlayerIds,
  isPollLocked,
  matchForWeek,
  nextActionFor,
  requiresReview,
  resultWinnerId,
  selectionState,
  summarizeResult,
  teamNameFor,
  validateTeams,
} from './domain';
import type { Availability, Match, Team, TeamMember, Week } from './types';

const week: Week = {
  id: 'week-1',
  groupId: 'group-1',
  weekStart: '2026-12-07',
  status: 'poll_open',
  pollOpenedAt: '2026-12-07T06:00:00.000Z',
  captainsSetAt: null,
  frozenAt: null,
  completedAt: null,
};

const frozenWeek: Week = { ...week, status: 'frozen', frozenAt: '2026-12-11T18:00:00.000Z' };

function votes(statuses: Array<'in' | 'out' | 'maybe'>): Availability[] {
  return statuses.map((status, index) => ({
    id: `av-${index}`,
    weekId: week.id,
    playerId: `p${index}`,
    status,
    updatedAt: '2026-12-07T07:00:00.000Z',
    flagged: false,
    note: null,
  }));
}

function teams(): Team[] {
  return [
    { id: 'team-a', weekId: week.id, captainPlayerId: 'p0', name: "Ravi's XI", createdAt: '2026-12-08T06:00:00.000Z' },
    { id: 'team-b', weekId: week.id, captainPlayerId: 'p1', name: "Sam's XI", createdAt: '2026-12-08T06:00:01.000Z' },
  ];
}

function members(teamId: string, playerIds: string[]): TeamMember[] {
  return playerIds.map((playerId, index) => ({
    id: `${teamId}-m-${playerId}`,
    teamId,
    playerId,
    isSubstitute: false,
    addedAt: `2026-12-09T06:00:0${index}.000Z`,
  }));
}

describe('selection unlock rule', () => {
  it('requires exactly two captains before unlocking', () => {
    const state = selectionState(week, [], votes(Array(12).fill('in')));
    expect(state.unlocked).toBe(false);
    expect(state.captains).toBe(0);
    expect(state.reason).toContain('two captains');
  });

  it('stays locked below 10 IN and unlocks at 10', () => {
    const nine = selectionState(week, teams(), votes([...Array(9).fill('in'), 'maybe'] as never));
    expect(nine.inCount).toBe(9);
    expect(nine.unlocked).toBe(false);
    expect(nine.reason).toContain(`${MIN_PLAYERS_TO_UNLOCK} IN`);

    const ten = selectionState(week, teams(), votes([...Array(10).fill('in'), 'out'] as never));
    expect(ten.inCount).toBe(MIN_PLAYERS_TO_UNLOCK);
    expect(ten.unlocked).toBe(true);
  });
});

describe('availability counting', () => {
  it('counts votes per status and treats missing players as no vote', () => {
    const counts = countVotes(votes(['in', 'in', 'out', 'maybe']), 6);
    expect(counts).toMatchObject({ in: 2, out: 1, maybe: 1, noVote: 2, total: 6 });
  });

  it('returns IN player ids only', () => {
    expect(inPlayerIds(votes(['in', 'out', 'in']))).toEqual(['p0', 'p2']);
  });

  it('flags selected players who turned OUT for review', () => {
    const rows = votes(['out', 'in']);
    rows[0].flagged = true;
    expect(requiresReview(rows).map((row) => row.playerId)).toEqual(['p0']);
  });

  it('locks voting once the week is frozen or completed', () => {
    expect(isPollLocked(frozenWeek)).toBe(true);
    expect(canVote('player', 'p3', 'p3', frozenWeek)).toBe(false);
    expect(canVote('player', 'p3', 'p3', week)).toBe(true);
    expect(canVote('player', 'p4', 'p3', week)).toBe(false);
    expect(canEditTeams('captain', frozenWeek)).toBe(false);
    expect(canEditTeams('captain', week)).toBe(true);
  });
});

describe('team rules', () => {
  it('builds team names from the captain first name', () => {
    expect(teamNameFor('Ravi Kumar')).toBe("Ravi's XI");
  });

  it('accepts two equal fielded sides of at least five', () => {
    const result = validateTeams({
      teams: teams(),
      teamMembers: [...members('team-a', ['p0', 'p2', 'p3', 'p4', 'p5']), ...members('team-b', ['p1', 'p6', 'p7', 'p8', 'p9'])],
      inPlayerIds: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'],
      weekId: week.id,
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.sizes.map((size) => size.fielded)).toEqual([5, 5]);
  });

  it('rejects a player selected by both teams', () => {
    const result = validateTeams({
      teams: teams(),
      teamMembers: [...members('team-a', ['p0', 'p2', 'p3', 'p4', 'p5']), ...members('team-b', ['p1', 'p2', 'p7', 'p8', 'p9'])],
      inPlayerIds: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p7', 'p8', 'p9'],
      weekId: week.id,
      playerNames: { p2: 'Arun' },
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('Arun is selected by both teams');
  });

  it('rejects unequal fielded sizes and sides below five', () => {
    const uneven = validateTeams({
      teams: teams(),
      teamMembers: [...members('team-a', ['p0', 'p2', 'p3', 'p4', 'p5']), ...members('team-b', ['p1', 'p6'])],
      inPlayerIds: [],
      weekId: week.id,
    });
    expect(uneven.ok).toBe(false);
    expect(uneven.errors.join(' ')).toContain('Fielded players must be equal');

    const tooSmall = validateTeams({
      teams: teams(),
      teamMembers: [...members('team-a', ['p0', 'p2']), ...members('team-b', ['p1', 'p6'])],
      inPlayerIds: [],
      weekId: week.id,
    });
    expect(tooSmall.ok).toBe(false);
    expect(tooSmall.errors.join(' ')).toContain(`at least ${MIN_FIELDED_SIDE} fielded players`);
  });

  it('requires the captain to be in their own team', () => {
    const result = validateTeams({
      teams: teams(),
      teamMembers: [...members('team-a', ['p2', 'p3', 'p4', 'p5', 'p6']), ...members('team-b', ['p1', 'p7', 'p8', 'p9', 'p10'])],
      inPlayerIds: [],
      weekId: week.id,
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('must be in their own team');
  });

  it('warns about IN players who are not picked yet', () => {
    const result = validateTeams({
      teams: teams(),
      teamMembers: [...members('team-a', ['p0', 'p2', 'p3', 'p4', 'p5']), ...members('team-b', ['p1', 'p6', 'p7', 'p8', 'p9'])],
      inPlayerIds: ['p0', 'p1', 'p10'],
      weekId: week.id,
    });
    expect(result.ok).toBe(true);
    expect(result.warnings.join(' ')).toContain('not in a team yet');
  });
});

describe('match helpers', () => {
  it('picks the winner or a tie from the scores', () => {
    expect(resultWinnerId('a', 'b', { runs: 120 }, { runs: 118 })).toBe('a');
    expect(resultWinnerId('a', 'b', { runs: 100 }, { runs: 101 })).toBe('b');
    expect(resultWinnerId('a', 'b', { runs: 99 }, { runs: 99 })).toBe('tie');
  });

  it('summarizes a saved result', () => {
    const teamList = teams();
    const text = summarizeResult(
      {
        teamAId: 'team-a',
        teamBId: 'team-b',
        teamA: { runs: 120, wickets: 7, overs: 16 },
        teamB: { runs: 118, wickets: 9, overs: 16 },
        winnerTeamId: 'team-a',
        playerOfMatchId: 'p3',
        notes: null,
      },
      teamList,
      { p3: 'Arun' },
    );
    expect(text).toContain("Ravi's XI won by 2 runs");
    expect(text).toContain('Player of the match: Arun');
  });

  it('finds the match for a week', () => {
    const match: Match = {
      id: 'm1',
      groupId: 'group-1',
      weekId: week.id,
      teamAId: 'team-a',
      teamBId: 'team-b',
      status: 'scheduled',
      result: null,
      scorerPlayerId: null,
      playedOn: null,
      createdAt: '2026-12-11T18:00:00.000Z',
    };
    expect(matchForWeek([match], week.id)?.id).toBe('m1');
    expect(matchForWeek([match], 'other-week')).toBeNull();
  });
});

describe('next action guidance', () => {
  const base = { teams: [], availability: [], match: null, myVote: null, reviewCount: 0 };

  it('asks the admin to open the poll when there is no week', () => {
    const action = nextActionFor({ ...base, role: 'admin', week: null });
    expect(action.to).toBe('/availability');
    expect(action.title).toContain('Open the weekly poll');
  });

  it('asks the admin to assign captains before selection', () => {
    const action = nextActionFor({
      ...base,
      role: 'admin',
      week,
      availability: votes(Array(11).fill('in')),
    });
    expect(action.to).toBe('/captains');
    expect(action.title).toContain('Assign two captains');
  });

  it('sends players to the match dashboard path when frozen', () => {
    const action = nextActionFor({ ...base, role: 'player', week: frozenWeek });
    expect(action.to).toBe('/final-teams');
  });

  it('sends the scorer to the match dashboard once teams are frozen', () => {
    const action = nextActionFor({ ...base, role: 'scorer', week: frozenWeek });
    expect(action.to).toBe('/match');
  });
});
