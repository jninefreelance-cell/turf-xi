import { Link } from 'react-router-dom';
import { useApp } from '../lib/store';
import { Avatar, Banner, Button, Card, CardHead, EmptyState, Pill } from '../components/ui';
import {
  MIN_PLAYERS_TO_UNLOCK,
  inPlayerIds,
  membersOf,
  requiresReview,
  teamNameFor,
  teamsForWeek,
  validateTeams,
} from '../lib/domain';
import { firstName, formatWeekRange } from '../lib/format';
import { WEEK_STATUS_LABEL, WEEK_STATUS_TONE } from '../lib/labels';

export default function Teams() {
  const { snapshot, me, week, mutate } = useApp();
  if (!snapshot || !me) return null;

  const rows = week ? snapshot.availability.filter((row) => row.weekId === week.id) : [];
  const weekTeams = teamsForWeek(snapshot.teams, week?.id);
  const inIds = inPlayerIds(rows);
  const playerById = new Map(snapshot.players.map((player) => [player.id, player]));
  const playerNames = Object.fromEntries(snapshot.players.map((player) => [player.id, player.name]));
  const locked = week ? week.status === 'frozen' || week.status === 'completed' : false;
  const canEdit =
    (me.role === 'admin' || me.role === 'captain') && week?.status === 'captains_set' && !locked;

  const validation = validateTeams({
    teams: snapshot.teams,
    teamMembers: snapshot.teamMembers,
    inPlayerIds: inIds,
    weekId: week?.id,
    playerNames,
  });

  const selectedIds = new Set(
    snapshot.teamMembers
      .filter((member) => weekTeams.some((team) => team.id === member.teamId))
      .map((member) => member.playerId),
  );
  const pool = inIds
    .filter((playerId) => !selectedIds.has(playerId))
    .map((playerId) => playerById.get(playerId))
    .filter((player): player is NonNullable<typeof player> => Boolean(player));
  const flagged = requiresReview(rows);
  const selectionUnlocked = inIds.length >= MIN_PLAYERS_TO_UNLOCK;

  if (!week) {
    return (
      <Card>
        <EmptyState
          icon="🧢"
          title="No active week"
          text="Open the availability poll first. Captains and teams follow the Monday poll."
        />
      </Card>
    );
  }

  if (weekTeams.length < 2) {
    return (
      <Card>
        <EmptyState
          icon="🧢"
          title="Teams are not created yet"
          text="The admin assigns exactly two captains on Tuesday. Team selection starts right after."
          action={
            <Link to="/captains" className="btn btn-ghost">
              Captain assignment
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <div className="section-title">Team selection</div>
          <div className="small muted">{formatWeekRange(week.weekStart)}</div>
        </div>
        <Pill tone={WEEK_STATUS_TONE[week.status]}>{WEEK_STATUS_LABEL[week.status]}</Pill>
      </div>

      {locked ? (
        <Banner>
          <span>
            <b>Teams confirmed.</b> Availability was frozen on Friday. See{' '}
            <Link to="/final-teams" style={{ textDecoration: 'underline' }}>
              final teams
            </Link>
            .
          </span>
        </Banner>
      ) : !selectionUnlocked ? (
        <Banner tone="warn">
          <span>
            <b>Selection locked.</b> {inIds.length}/{MIN_PLAYERS_TO_UNLOCK} players are IN. The pool
            opens when at least {MIN_PLAYERS_TO_UNLOCK} players vote IN.
          </span>
        </Banner>
      ) : (
        <Banner tone="info">
          <span>
            <b>Selection open.</b> {pool.length} available player{pool.length === 1 ? '' : 's'} left
            in the pool. New IN votes join the pool until Friday freeze.
          </span>
        </Banner>
      )}

      {flagged.length > 0 ? (
        <Card tone="warn">
          <CardHead
            title="Availability changes to review"
            sub="A selected player changed to OUT. Admin decides."
          />
          <div className="list">
            {flagged.map((row) => {
              const player = playerById.get(row.playerId);
              return (
                <div key={row.id} className="list-row flagged">
                  <div className="grow">
                    <div className="list-name">{player?.name ?? 'Unknown'}</div>
                    <div className="list-meta">Selected player is now OUT</div>
                  </div>
                  {me.role === 'admin' ? (
                    <div className="row" style={{ gap: 6 }}>
                      <Button
                        small
                        full={false}
                        onClick={() =>
                          void mutate(
                            (api, session) => api.resolveReview(session, row.id, 'keep'),
                            'Player kept',
                          )
                        }
                      >
                        Keep
                      </Button>
                      <Button
                        small
                        full={false}
                        variant="danger"
                        onClick={() =>
                          void mutate(
                            (api, session) => api.resolveReview(session, row.id, 'remove'),
                            'Player removed',
                          )
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  ) : (
                    <Pill tone="out">Flagged</Pill>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {weekTeams.map((team, index) => {
        const members = membersOf(snapshot.teamMembers, team.id);
        const captain = team.captainPlayerId ? playerById.get(team.captainPlayerId) : null;
        const fielded = members.filter((member) => !member.isSubstitute).length;
        const subs = members.length - fielded;
        return (
          <Card key={team.id} className={`team-card ${index === 0 ? 'alpha' : 'beta'}`}>
            <div className="team-head">
              <div className="grow">
                <div className="team-name">
                  {team.name || teamNameFor(captain?.name ?? 'Captain')}
                </div>
                <div className="tiny muted">
                  Captain {captain?.name ?? '—'} · {fielded} fielded
                  {subs > 0 ? ` · ${subs} sub${subs === 1 ? '' : 's'}` : ''}
                </div>
              </div>
              <div className="team-count">{members.length}</div>
            </div>
            {members.length === 0 ? (
              <div className="tiny muted">No players picked yet.</div>
            ) : (
              <div className="list">
                {[...members]
                  .sort((a, b) => Number(b.playerId === team.captainPlayerId) - Number(a.playerId === team.captainPlayerId))
                  .map((member) => {
                    const player = playerById.get(member.playerId);
                    const isCaptain = member.playerId === team.captainPlayerId;
                    return (
                      <div key={member.id} className="list-row">
                        <Avatar name={player?.name ?? '?'} small captain={isCaptain} />
                        <div className="grow">
                          <div className="list-name">{player?.name ?? 'Unknown'}</div>
                          <div className="list-meta">
                            {isCaptain ? 'Captain' : member.isSubstitute ? 'Substitute' : 'Fielded'}
                          </div>
                        </div>
                        {canEdit && !isCaptain ? (
                          <div className="row" style={{ gap: 6 }}>
                            <Button
                              small
                              full={false}
                              variant="ghost"
                              onClick={() =>
                                void mutate(
                                  (api, session) =>
                                    api.setSubstitute(session, member.id, !member.isSubstitute),
                                  'Team updated',
                                )
                              }
                            >
                              {member.isSubstitute ? 'Field' : 'Sub'}
                            </Button>
                            <Button
                              small
                              full={false}
                              variant="danger"
                              onClick={() =>
                                void mutate(
                                  (api, session) => api.removeFromTeam(session, member.id),
                                  'Player removed',
                                )
                              }
                            >
                              ✕
                            </Button>
                          </div>
                        ) : (
                          <Pill tone={isCaptain ? 'live' : member.isSubstitute ? 'maybe' : 'dark'}>
                            {isCaptain ? 'C' : member.isSubstitute ? 'Sub' : 'XI'}
                          </Pill>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </Card>
        );
      })}

      <Card>
        <CardHead
          title="Available players"
          sub={
            pool.length > 0
              ? 'Tap a team button to add the player.'
              : 'Every IN player has been picked.'
          }
        />
        {pool.length === 0 ? (
          <div className="tiny muted">Pool is empty.</div>
        ) : (
          <div className="list">
            {pool.map((player) => (
              <div key={player.id} className="list-row">
                <Avatar name={player.name} small />
                <div className="grow">
                  <div className="list-name">{player.name}</div>
                  <div className="list-meta">{player.role === 'player' ? 'Player' : player.role}</div>
                </div>
                {canEdit ? (
                  <div className="row" style={{ gap: 6 }}>
                    {weekTeams.map((team) => {
                      const captain = team.captainPlayerId
                        ? playerById.get(team.captainPlayerId)
                        : null;
                      return (
                        <Button
                          key={team.id}
                          small
                          full={false}
                          variant={team.id === weekTeams[0].id ? 'primary' : 'ghost'}
                          disabled={!selectionUnlocked}
                          onClick={() =>
                            void mutate(
                              (api, session) => api.addToTeam(session, team.id, player.id),
                              `${player.name} added`,
                            )
                          }
                        >
                          {firstName(captain?.name ?? 'Team')}
                        </Button>
                      );
                    })}
                  </div>
                ) : (
                  <Pill tone="dark">Available</Pill>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <CardHead
          title="Confirm teams"
          sub="Friday: close the poll, freeze availability and confirm the sides."
        />
        {validation.errors.length > 0 ? (
          <div className="stack-sm" style={{ marginBottom: 12 }}>
            {validation.errors.map((error) => (
              <div key={error} className="error-text">
                • {error}
              </div>
            ))}
          </div>
        ) : null}
        {validation.warnings.length > 0 ? (
          <div className="stack-sm" style={{ marginBottom: 12 }}>
            {validation.warnings.map((warning) => (
              <div key={warning} className="tiny" style={{ color: 'var(--gold)' }}>
                • {warning}
              </div>
            ))}
          </div>
        ) : null}
        <Button
          variant="lime"
          disabled={!canEdit || !validation.ok}
          onClick={() =>
            void mutate(
              (api, session) => api.freezeWeek(session, week.id),
              'Availability frozen and teams confirmed',
            )
          }
        >
          Confirm teams &amp; freeze poll
        </Button>
        {!canEdit ? (
          <div className="tiny muted" style={{ marginTop: 8 }}>
            {locked
              ? 'Teams are already confirmed for this week.'
              : 'Only the admin or the two captains can confirm teams.'}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
