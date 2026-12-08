import { Link } from 'react-router-dom';
import { useApp } from '../lib/store';
import { Avatar, Card, CardHead, EmptyState, Pill } from '../components/ui';
import { summarizeResult } from '../lib/domain';
import { formatDateLong, formatWeekRange } from '../lib/format';

export default function History() {
  const { snapshot } = useApp();
  if (!snapshot) return null;

  const weekById = new Map(snapshot.weeks.map((week) => [week.id, week]));
  const playerById = new Map(snapshot.players.map((player) => [player.id, player]));
  const playerNames = Object.fromEntries(snapshot.players.map((player) => [player.id, player.name]));

  const played = snapshot.matches
    .filter((match) => match.result)
    .sort((a, b) => {
      const weekA = weekById.get(a.weekId)?.weekStart ?? '';
      const weekB = weekById.get(b.weekId)?.weekStart ?? '';
      return weekB.localeCompare(weekA);
    });

  if (played.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="📖"
          title="No results yet"
          text="Saved match results appear here with scorecards and player of the match."
          action={
            <Link to="/match" className="btn btn-ghost">
              Match dashboard
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <div className="stack">
      <div className="section-title">Match history</div>
      <div className="small muted">{played.length} completed {played.length === 1 ? 'match' : 'matches'}</div>

      {played.map((match) => {
        const result = match.result!;
        const week = weekById.get(match.weekId);
        const pom = result.playerOfMatchId ? playerById.get(result.playerOfMatchId) : null;
        return (
          <Card key={match.id}>
            <CardHead
              title={week ? formatWeekRange(week.weekStart) : formatDateLong(match.playedOn ?? '')}
              sub={week ? formatDateLong(match.playedOn ?? week.weekStart) : undefined}
              action={<Pill tone="in">Result</Pill>}
            />
            <div className="small" style={{ lineHeight: 1.7 }}>
              {summarizeResult(result, snapshot.teams, playerNames)}
            </div>
            {result.notes ? (
              <div className="tiny muted" style={{ marginTop: 8 }}>
                “{result.notes}”
              </div>
            ) : null}
            {pom ? (
              <div className="row" style={{ marginTop: 12 }}>
                <Avatar name={pom.name} small />
                <div className="grow">
                  <div className="list-name">{pom.name}</div>
                  <div className="list-meta">Player of the match</div>
                </div>
              </div>
            ) : null}
          </Card>
        );
      })}
    </div>
  );
}
