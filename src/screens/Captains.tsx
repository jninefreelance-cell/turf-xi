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
  Pill,
  RoleBadge,
} from '../components/ui';
import { inPlayerIds, teamNameFor, teamsForWeek, voteFor } from '../lib/domain';
import { VOTE_LABEL, VOTE_TONE, WEEK_STATUS_LABEL, WEEK_STATUS_TONE } from '../lib/labels';

export default function Captains() {
  const { snapshot, me, week, mutate } = useApp();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  if (!snapshot || !me) return null;

  const isAdmin = me.role === 'admin';
  const rows = week ? snapshot.availability.filter((row) => row.weekId === week.id) : [];
  const weekTeams = teamsForWeek(snapshot.teams, week?.id);
  const locked = week ? week.status === 'frozen' || week.status === 'completed' : false;
  const activePlayers = snapshot.players.filter((player) => player.active);
  const inIds = inPlayerIds(rows);
  const candidates = activePlayers.filter((player) => inIds.includes(player.id));
  const playerById = new Map(snapshot.players.map((player) => [player.id, player]));

  function toggle(playerId: string) {
    setSelected((current) => {
      if (current.includes(playerId)) return current.filter((id) => id !== playerId);
      if (current.length >= 2) return [current[1], playerId];
      return [...current, playerId];
    });
  }

  if (!week) {
    return (
      <Card>
        <EmptyState
          icon="🧢"
          title="No week to set captains for"
          text="Open the availability poll first, then assign exactly two captains on Tuesday."
          action={
            isAdmin ? (
              <Button
                onClick={() =>
                  void mutate(
                    (api, session) =>
                      api.openPoll(session, new Date().toISOString().slice(0, 10)),
                    'Poll opened',
                  )
                }
              >
                Open poll
              </Button>
            ) : undefined
          }
        />
      </Card>
    );
  }

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <div className="section-title">Captain assignment</div>
          <div className="small muted">Two captains, two teams.</div>
        </div>
        <Pill tone={WEEK_STATUS_TONE[week.status]}>{WEEK_STATUS_LABEL[week.status]}</Pill>
      </div>

      {weekTeams.length === 2 ? (
        <Card tone="accent">
          <CardHead title="Captains for this week" sub="Team names follow the captain names." />
          <div className="list">
            {weekTeams.map((team) => {
              const captain = team.captainPlayerId ? playerById.get(team.captainPlayerId) : null;
              return (
                <div key={team.id} className="list-row">
                  <Avatar name={captain?.name ?? team.name} small captain />
                  <div className="grow">
                    <div className="list-name">{team.name}</div>
                    <div className="list-meta">Captain · {captain?.name ?? 'Unknown'}</div>
                  </div>
                  <RoleBadge role="captain" />
                </div>
              );
            })}
          </div>
          <div className="row" style={{ marginTop: 14, gap: 8 }}>
            <Link to="/teams" className="btn btn-lime">
              Go to team selection
            </Link>
            {isAdmin && !locked ? (
              confirmReset ? (
                <Button
                  variant="danger"
                  full={false}
                  onClick={() => {
                    void mutate(
                      (api, session) => api.clearCaptains(session, week.id),
                      'Captains cleared',
                    );
                    setConfirmReset(false);
                  }}
                >
                  Confirm reset
                </Button>
              ) : (
                <Button variant="ghost" full={false} onClick={() => setConfirmReset(true)}>
                  Reset
                </Button>
              )
            ) : null}
          </div>
        </Card>
      ) : null}

      {!isAdmin ? (
        <Card>
          <EmptyState
            icon="👀"
            title={weekTeams.length === 2 ? 'Captains are set' : 'Waiting for the admin'}
            text={
              weekTeams.length === 2
                ? 'Captains can edit the sides until the Friday freeze.'
                : 'The admin assigns exactly two captains on Tuesday.'
            }
          />
        </Card>
      ) : locked ? (
        <Banner>
          <span>
            <b>Availability is frozen.</b> Teams are confirmed for this week; captain changes are
            closed.
          </span>
        </Banner>
      ) : (
        <Card>
          <CardHead
            title="Pick exactly two captains"
            sub={`${candidates.length} players are IN · ${selected.length}/2 selected`}
          />
          {candidates.length < 2 ? (
            <Banner tone="warn">
              At least two players must be IN before captains can be assigned.
            </Banner>
          ) : null}
          <div className="list">
            {candidates.map((player) => {
              const vote = voteFor(rows, player.id);
              const isSelected = selected.includes(player.id);
              return (
                <div
                  key={player.id}
                  className={`list-row selectable ${isSelected ? 'selected' : ''}`}
                  onClick={() => toggle(player.id)}
                  role="button"
                >
                  <Avatar name={player.name} small captain={isSelected} />
                  <div className="grow">
                    <div className="list-name">{player.name}</div>
                    <div className="list-meta">
                      <RoleBadge role={player.role} />
                    </div>
                  </div>
                  {vote ? <Pill tone={VOTE_TONE[vote]}>{VOTE_LABEL[vote]}</Pill> : null}
                  <span className="pill in">{isSelected ? '✓ Captain' : 'Select'}</span>
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 14 }}>
            <Button
              disabled={selected.length !== 2}
              onClick={() =>
                void mutate(
                  (api, session) => api.assignCaptains(session, week.id, selected),
                  'Captains assigned',
                )
              }
            >
              {weekTeams.length === 2 ? 'Replace captains' : 'Confirm two captains'}
            </Button>
          </div>
          {candidates.length === 0 ? (
            <div className="tiny muted" style={{ marginTop: 10 }}>
              Nobody has voted IN yet. Players vote on the availability screen.
            </div>
          ) : null}
        </Card>
      )}

      <Card flat>
        <CardHead title="How the week runs" />
        <div className="small muted" style={{ lineHeight: 1.7 }}>
          Mon poll opens · Tue two captains · 10+ IN unlocks selection · Wed/Thu new IN players
          join the pool · Fri freeze and confirm · Sat match and result.
        </div>
      </Card>
    </div>
  );
}
