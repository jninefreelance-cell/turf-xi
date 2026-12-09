import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../lib/store';
import {
  Avatar,
  Banner,
  Button,
  Card,
  CardHead,
  EmptyState,
  Field,
  Input,
  Pill,
  Select,
  Textarea,
} from '../components/ui';
import { matchForWeek, membersOf, summarizeResult, teamsForWeek } from '../lib/domain';
import { addDays, formatDateLong, formatWeekRange } from '../lib/format';
import { WEEK_STATUS_LABEL, WEEK_STATUS_TONE } from '../lib/labels';

function toNumber(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export default function Match() {
  const { snapshot, me, week, mutate } = useApp();
  const match = snapshot && week ? matchForWeek(snapshot.matches, week.id) : null;

  const [aRuns, setARuns] = useState(() => String(match?.result?.teamA.runs ?? ''));
  const [aWK, setAWK] = useState(() => String(match?.result?.teamA.wickets ?? ''));
  const [aOvers, setAOvers] = useState(() => String(match?.result?.teamA.overs ?? ''));
  const [bRuns, setBRuns] = useState(() => String(match?.result?.teamB.runs ?? ''));
  const [bWK, setBWK] = useState(() => String(match?.result?.teamB.wickets ?? ''));
  const [bOvers, setBOvers] = useState(() => String(match?.result?.teamB.overs ?? ''));
  const [pom, setPom] = useState(() => match?.result?.playerOfMatchId ?? '');
  const [notes, setNotes] = useState(() => match?.result?.notes ?? '');

  if (!snapshot || !me || !week) {
    return (
      <Card>
        <EmptyState
          icon="🏟️"
          title="No match this week"
          text="Open the availability poll and confirm teams first."
          action={
            <Link to="/availability" className="btn btn-ghost">
              Availability
            </Link>
          }
        />
      </Card>
    );
  }

  const weekTeams = teamsForWeek(snapshot.teams, week.id);
  const playerById = new Map(snapshot.players.map((player) => [player.id, player]));
  const playerNames = Object.fromEntries(snapshot.players.map((player) => [player.id, player.name]));
  const saturday = addDays(week.weekStart, 5);
  const confirmed = week.status === 'frozen' || week.status === 'completed';
  const scorer = match?.scorerPlayerId ? playerById.get(match.scorerPlayerId) : null;
  const isAdmin = me.role === 'admin';
  const canScore =
    isAdmin || (me.role === 'scorer' && (!match?.scorerPlayerId || match.scorerPlayerId === me.id));
  const activePlayers = snapshot.players.filter((player) => player.active);

  if (!match || weekTeams.length < 2) {
    return (
      <Card>
        <EmptyState
          icon="🏟️"
          title="Match dashboard locked"
          text="The match dashboard opens once two captains are assigned and teams are built."
          action={
            <Link to="/teams" className="btn btn-ghost">
              Team selection
            </Link>
          }
        />
      </Card>
    );
  }

  const teamA = weekTeams.find((team) => team.id === match.teamAId) ?? weekTeams[0];
  const teamB = weekTeams.find((team) => team.id === match.teamBId) ?? weekTeams[1];
  const squad = [...membersOf(snapshot.teamMembers, teamA.id), ...membersOf(snapshot.teamMembers, teamB.id)];

  const runsA = toNumber(aRuns);
  const runsB = toNumber(bRuns);
  const winnerId = runsA === runsB ? 'tie' : runsA > runsB ? teamA.id : teamB.id;
  const winnerLabel =
    winnerId === 'tie'
      ? 'Tie — scores level'
      : `${winnerId === teamA.id ? teamA.name : teamB.name} wins`;

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <div className="section-title">Match dashboard</div>
          <div className="small muted">
            {formatDateLong(saturday)} · {formatWeekRange(week.weekStart)}
          </div>
        </div>
        <Pill tone={match.status === 'completed' ? 'in' : WEEK_STATUS_TONE[week.status]}>
          {match.status === 'completed' ? 'Result saved' : WEEK_STATUS_LABEL[week.status]}
        </Pill>
      </div>

      {!confirmed ? (
        <Banner tone="warn">
          <span>
            <b>Teams are not confirmed yet.</b> The match dashboard is read-only until the Friday
            freeze. <Link to="/teams" style={{ textDecoration: 'underline' }}>Confirm teams</Link>.
          </span>
        </Banner>
      ) : null}

      <Card className="team-card alpha">
        <div className="team-head">
          <div className="grow">
            <div className="team-name">{teamA.name}</div>
            <div className="tiny muted">
              Captain {playerById.get(teamA.captainPlayerId)?.name ?? '—'} ·{' '}
              {membersOf(snapshot.teamMembers, teamA.id).filter((member) => !member.isSubstitute).length}{' '}
              fielded
            </div>
          </div>
        </div>
      </Card>
      <Card className="team-card beta">
        <div className="team-head">
          <div className="grow">
            <div className="team-name">{teamB.name}</div>
            <div className="tiny muted">
              Captain {playerById.get(teamB.captainPlayerId)?.name ?? '—'} ·{' '}
              {membersOf(snapshot.teamMembers, teamB.id).filter((member) => !member.isSubstitute).length}{' '}
              fielded
            </div>
          </div>
        </div>
      </Card>

      {/*
        assign_scorer() rejects a completed week, so the picker is only offered
        while the match can still change. The saved-result card below already
        shows who scored.
      */}
      {isAdmin && match.status !== 'completed' ? (
        <Card>
          <CardHead title="Scorer" sub="The assigned scorer records the result." />
          <Field label="Assigned scorer">
            <Select
              value={match.scorerPlayerId ?? ''}
              onChange={(event) =>
                void mutate(
                  (api, session) =>
                    api.assignScorer(session, match.id, event.target.value || null),
                  'Scorer updated',
                )
              }
            >
              <option value="">Not assigned</option>
              {activePlayers.map((player) => (
                <option key={player.id} value={player.id}>
                  {player.name}
                </option>
              ))}
            </Select>
          </Field>
        </Card>
      ) : null}

      {match.result ? (
        <Card tone="gold">
          <CardHead title="Saved result" sub={`Scorer: ${scorer?.name ?? '—'}`} />
          <div className="small" style={{ lineHeight: 1.7 }}>
            {summarizeResult(match.result, snapshot.teams, playerNames)}
          </div>
        </Card>
      ) : null}

      {!canScore ? (
        <Card>
          <EmptyState
            icon="✍️"
            title="Waiting for the scorer"
            text={`${scorer?.name ?? 'The scorer'} records the result after the game.`}
          />
        </Card>
      ) : (
        <Card>
          <CardHead
            title={match.result ? 'Edit result' : 'Record result'}
            sub="Runs, wickets and overs for both innings."
          />
          <div className="stack">
            <div className="two-col">
              <div className="stack-sm">
                <div className="label">{teamA.name}</div>
                <Field label="Runs">
                  <Input
                    inputMode="numeric"
                    value={aRuns}
                    onChange={(event) => setARuns(event.target.value)}
                    placeholder="0"
                  />
                </Field>
                <Field label="Wickets">
                  <Input
                    inputMode="numeric"
                    value={aWK}
                    onChange={(event) => setAWK(event.target.value)}
                    placeholder="0"
                  />
                </Field>
                <Field label="Overs">
                  <Input
                    inputMode="decimal"
                    value={aOvers}
                    onChange={(event) => setAOvers(event.target.value)}
                    placeholder="0"
                  />
                </Field>
              </div>
              <div className="stack-sm">
                <div className="label">{teamB.name}</div>
                <Field label="Runs">
                  <Input
                    inputMode="numeric"
                    value={bRuns}
                    onChange={(event) => setBRuns(event.target.value)}
                    placeholder="0"
                  />
                </Field>
                <Field label="Wickets">
                  <Input
                    inputMode="numeric"
                    value={bWK}
                    onChange={(event) => setBWK(event.target.value)}
                    placeholder="0"
                  />
                </Field>
                <Field label="Overs">
                  <Input
                    inputMode="decimal"
                    value={bOvers}
                    onChange={(event) => setBOvers(event.target.value)}
                    placeholder="0"
                  />
                </Field>
              </div>
            </div>

            <div className="banner info">
              <span>
                <b>{winnerLabel}</b>
                <br />
                {runsA}/{toNumber(aWK)} vs {runsB}/{toNumber(bWK)}
              </span>
            </div>

            <Field label="Player of the match">
              <Select value={pom} onChange={(event) => setPom(event.target.value)}>
                <option value="">Not selected</option>
                {squad.map((member) => {
                  const player = playerById.get(member.playerId);
                  return (
                    <option key={member.id} value={member.playerId}>
                      {player?.name ?? 'Unknown'}
                    </option>
                  );
                })}
              </Select>
            </Field>

            <Field label="Match notes" hint="Optional — pitch, highlights, anything to remember.">
              <Textarea
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={3}
                placeholder="Last-over finish, 2 wickets in the final over…"
              />
            </Field>

            <Button
              variant="lime"
              disabled={!confirmed}
              onClick={() =>
                void mutate(
                  (api, session) =>
                    api.saveResult(session, match.id, {
                      teamAId: teamA.id,
                      teamBId: teamB.id,
                      teamA: { runs: runsA, wickets: toNumber(aWK), overs: toNumber(aOvers) },
                      teamB: { runs: runsB, wickets: toNumber(bWK), overs: toNumber(bOvers) },
                      winnerTeamId: winnerId,
                      playerOfMatchId: pom || null,
                      notes: notes.trim(),
                    }),
                  'Match result saved',
                )
              }
            >
              {match.result ? 'Update result' : 'Save result'}
            </Button>
            {!confirmed ? (
              <div className="tiny muted">Confirm teams on Friday before saving the result.</div>
            ) : null}
          </div>
        </Card>
      )}

      <Card flat>
        <CardHead title="Playing squads" />
        <div className="list">
          {squad.map((member) => {
            const player = playerById.get(member.playerId);
            const isTeamA = member.teamId === teamA.id;
            return (
              <div key={member.id} className="list-row">
                <Avatar name={player?.name ?? '?'} small />
                <div className="grow">
                  <div className="list-name">{player?.name ?? 'Unknown'}</div>
                  <div className="list-meta">{isTeamA ? teamA.name : teamB.name}</div>
                </div>
                <Pill tone={member.isSubstitute ? 'maybe' : 'dark'}>
                  {member.isSubstitute ? 'Sub' : 'XI'}
                </Pill>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
