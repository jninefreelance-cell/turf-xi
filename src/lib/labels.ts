import type { MatchStatus, Role, VoteStatus, WeekStatus } from './types';

export const WEEK_STATUS_LABEL: Record<WeekStatus, string> = {
  poll_open: 'Poll open',
  captains_set: 'Captains set',
  frozen: 'Teams confirmed',
  completed: 'Week complete',
};

export const WEEK_STATUS_TONE: Record<WeekStatus, 'live' | 'in' | 'maybe' | 'dark'> = {
  poll_open: 'live',
  captains_set: 'in',
  frozen: 'in',
  completed: 'dark',
};

export const WEEK_STEP_HINT: Record<WeekStatus, string> = {
  poll_open: 'Vote IN / OUT / MAYBE. Poll stays open until Friday.',
  captains_set: 'Captains are picking sides. Update your vote any time until Friday.',
  frozen: 'Availability is frozen. Check your team before the match.',
  completed: 'Result saved. Match history has every game.',
};

export const VOTE_LABEL: Record<VoteStatus, string> = {
  in: 'IN',
  out: 'OUT',
  maybe: 'MAYBE',
};

export const VOTE_TONE: Record<VoteStatus, 'in' | 'out' | 'maybe'> = {
  in: 'in',
  out: 'out',
  maybe: 'maybe',
};

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Admin',
  captain: 'Captain',
  player: 'Player',
  scorer: 'Scorer',
};

export const MATCH_STATUS_LABEL: Record<MatchStatus, string> = {
  scheduled: 'Scheduled',
  completed: 'Completed',
};

export const ROLE_OPTIONS: { value: Role; label: string }[] = [
  { value: 'player', label: 'Player' },
  { value: 'captain', label: 'Captain' },
  { value: 'scorer', label: 'Scorer' },
  { value: 'admin', label: 'Admin' },
];
