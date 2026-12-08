import { Link } from 'react-router-dom';
import { useApp } from '../lib/store';
import { Avatar, Banner, Card, CardHead, EmptyState, Pill } from '../components/ui';
import { matchForWeek, membersOf, summarizeResult, teamsForWeek } from '../lib/domain';
import { addDays, formatDateLong, formatWeekRange } from '../lib/format';
import { WEEK_STATUS_LABEL, WEEK_STATUS_TONE } from '../lib/labels';

export default function FinalTeams() {
  const { snapshot, me, week } = useApp();
  if (!snapshot || !me) return null;

  const weekTeams = teamsForWeek(snapshot.teams, week?.id);
  const playerById = new Map(snapshot.players.map((player) => [player.id, player]));
  const playerNames = Object.fromEntries(snapshot.players.map((player) => [player.id, player.name]));
  const match = matchForWeek(snapshot.matches, week?.id);
  const confirmed = week?.status === 'frozen' || week?.status === 'completed';
  const saturday = week ? addDays(week.weekStart, 5) : null;

  if (!week || weekTeams.length < 2) {
    return (
      <Card>
        <EmptyState
          icon="📋"
          title="Final teams not ready"
          text="Teams are confirmed on Friday after the poll is frozen."
          action={
            <Link to="/teams" className="btn btn-ghost">
              Team selection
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
          <div className="section-title">Final teams</div>
          <div className="small muted">{formatWeekRange(week.weekStart)}</div>
        </div>
        <Pill tone={WEEK_STATUS_TONE[week.status]}>{WEEK_STATUS_LABEL[week.status]}</Pill>
      </div>

      {!confirmed ? (
        <Banner tone="warn">
          <span>
            <b>Not confirmed yet.</b> Captains can still edit until the Friday freeze.
          </span>
        </Banner>
      ) : (
        <Banner tone="info">
          <span>
            <b>Confirmed.</b> {saturday ? `Match day ${formatDateLong(saturday)}.` : ''} Result is
            saved from the match dashboard.
          </span>
        </Banner>
      )}

      {weekTeams.map((team, index) => {
        const members = membersOf(snapshot.teamMembers, team.id);
        const captain = team.captainPlayerId ? playerById.get(team.captainPlayerId) : null;
        const fielded = members.filter((member) => !member.isSubstitute);
        const subs = members.filter((member) => member.isSubstitute);
        return (
          <Card key={team.id} className={`team-card ${index === 0 ? 'alpha' : 'beta'}`}>
            <div className="team-head">
              <div className="grow">
                <div className="team-name">{team.name}</div>
                <div className="tiny muted">Captain {captain?.name ?? '—'}</div>
              </div>
              <div className="team-count">{fielded.length}</div>
            </div>
            <div className="list">
              {fielded.map((member) => {
                const player = playerById.get(member.playerId);
                return (
                  <div key={member.id} className="list-row">
                    <Avatar
                      name={player?.name ?? '?'}
                      small
                      captain={member.playerId === team.captainPlayerId}
                    />
                    <div className="grow">
                      <div className="list-name">{player?.name ?? 'Unknown'}</div>
                      <div className="list-meta">
                        {member.playerId === team.captainPlayerId ? 'Captain' : 'Playing XI'}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {subs.length > 0 ? (
              <div style={{ marginTop: 12 }}>
                <div className="tiny muted" style={{ marginBottom: 6 }}>
                  Substitutes
                </div>
                <div className="chip-grid">
                  {subs.map((member) => {
                    const player = playerById.get(member.playerId);
                    return (
                      <span key={member.id} className="chip sub">
                        {player?.name ?? 'Unknown'}
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </Card>
        );
      })}

      <Card tone="gold">
        <CardHead
          title="Match day"
          sub={saturday ? formatDateLong(saturday) : undefined}
          action={
            <Link to="/match" className="btn btn-sm btn-ghost">
              Dashboard
            </Link>
          }
        />
        <div className="small" style={{ lineHeight: 1.7 }}>
          {match?.result
            ? summarizeResult(match.result, snapshot.teams, playerNames)
            : `Scorer: ${match?.scorerPlayerId ? playerById.get(match.scorerPlayerId)?.name ?? 'Assigned' : 'not assigned yet'}. Result is recorded after the game.`}
        </div>
      </Card>
    </div>
  );
}
