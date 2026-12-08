import type {
  Invitation,
  MatchResult,
  Role,
  Session,
  SignUpInput,
  Snapshot,
  VoteStatus,
  Week,
} from '../types';

export type DataMode = 'local' | 'supabase';

export interface PlayerPatch {
  name?: string;
  role?: Role;
  active?: boolean;
}

/**
 * Storage contract shared by the on-device adapter and the Supabase adapter.
 * Every mutation receives the current session so permissions can be re-checked
 * in the data layer as well as in the UI.
 */
export interface DataAdapter {
  readonly mode: DataMode;
  readonly label: string;

  getSession(): Promise<Session | null>;
  signUp(input: SignUpInput): Promise<Session>;
  signIn(input: { email: string; password: string }): Promise<Session>;
  signOut(): Promise<void>;
  onAuthChange(callback: (session: Session | null) => void): () => void;

  loadSnapshot(session: Session): Promise<Snapshot | null>;
  subscribe(session: Session, onChange: () => void): () => void;

  createGroup(session: Session, name: string): Promise<void>;
  renameGroup(session: Session, name: string): Promise<void>;
  createInvitation(session: Session, role: Role): Promise<Invitation>;
  revokeInvitation(session: Session, invitationId: string): Promise<void>;
  joinWithCode(session: Session, code: string): Promise<void>;

  addPlayer(session: Session, name: string): Promise<void>;
  updatePlayer(session: Session, playerId: string, patch: PlayerPatch): Promise<void>;
  removePlayer(session: Session, playerId: string): Promise<void>;

  openPoll(session: Session, weekStart: string): Promise<Week>;
  setAvailability(
    session: Session,
    weekId: string,
    playerId: string,
    status: VoteStatus,
  ): Promise<void>;
  resolveReview(
    session: Session,
    availabilityId: string,
    action: 'keep' | 'remove',
  ): Promise<void>;

  assignCaptains(session: Session, weekId: string, captainPlayerIds: string[]): Promise<void>;
  clearCaptains(session: Session, weekId: string): Promise<void>;

  addToTeam(session: Session, teamId: string, playerId: string): Promise<void>;
  removeFromTeam(session: Session, memberId: string): Promise<void>;
  setSubstitute(session: Session, memberId: string, isSubstitute: boolean): Promise<void>;

  freezeWeek(session: Session, weekId: string): Promise<void>;
  assignScorer(session: Session, matchId: string, playerId: string | null): Promise<void>;
  saveResult(session: Session, matchId: string, result: MatchResult): Promise<void>;
}
