import { useState } from 'react';
import { useApp } from '../lib/store';
import {
  Avatar,
  Banner,
  Button,
  Card,
  CardHead,
  EmptyState,
  Pill,
  Progress,
  RoleBadge,
  Segmented,
  Sheet,
  Stat,
} from '../components/ui';
import {
  MIN_PLAYERS_TO_UNLOCK,
  countVotes,
  isPollLocked,
  requiresReview,
  voteFor,
} from '../lib/domain';
import { addDays, formatWeekRange, isoDate, mondayOf } from '../lib/format';
import { VOTE_LABEL, VOTE_TONE, WEEK_STATUS_LABEL, WEEK_STATUS_TONE } from '../lib/labels';
import type { Player, VoteStatus } from '../lib/types';

export default function Availability() {
  const { snapshot, me, week, mutate } = useApp();
  const [editing, setEditing] = useState<Player | null>(null);
  if (!snapshot || !me) return null;

  const isAdmin = me.role === 'admin';
  const rows = week ? snapshot.availability.filter((row) => row.weekId === week.id) : [];
  const activePlayers = snapshot.players.filter((player) => player.active);
  const counts = countVotes(rows, activePlayers.length);
  const locked = isPollLocked(week);
  const myVote = week ? voteFor(rows, me.id) : null;
  const flagged = requiresReview(rows);
  const nextMonday = week ? addDays(week.weekStart, 7) : mondayOf(new Date());
  const canOpenNewWeek = !week || week.status === 'completed';

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <div className="section-title">Availability poll</div>
          <div className="small muted">{formatWeekRange(week?.weekStart ?? mondayOf(new Date()))}</div>
        </div>
        {week ? (
          <Pill tone={WEEK_STATUS_TONE[week.status]}>{WEEK_STATUS_LABEL[week.status]}</Pill>
        ) : (
          <Pill tone="dark">Not opened</Pill>
        )}
      </div>

      {!week ? (
        <Card>
          <EmptyState
            icon="🗳️"
            title="The poll is not open yet"
            text={
              isAdmin
                ? 'Open the Monday poll so the squad can vote IN, OUT or MAYBE.'
                : 'The admin opens the availability poll on Monday.'
            }
            action={
              isAdmin ? (
                <Button
                  onClick={() =>
                    void mutate(
                      (api, session) => api.openPoll(session, mondayOf(new Date())),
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
      ) : (
        <>
          {locked ? (
            <Banner>
              <span>
                <b>Poll closed.</b> Availability was frozen on Friday and teams are confirmed.
              </span>
            </Banner>
          ) : (
            <Card>
              <CardHead
                title="Your vote"
                sub={locked ? 'Locked' : 'Change any time before Friday freeze.'}
                action={
                  myVote ? <Pill tone={VOTE_TONE[myVote]}>{VOTE_LABEL[myVote]}</Pill> : null
                }
              />
              <Segmented<VoteStatus>
                value={myVote}
                disabled={locked}
                options={[
                  { value: 'in', label: 'IN', sub: 'Playing', tone: 'in' },
                  { value: 'out', label: 'OUT', sub: 'Not this week', tone: 'out' },
                  { value: 'maybe', label: 'MAYBE', sub: 'Unsure', tone: 'maybe' },
                ]}
                onChange={(status) =>
                  void mutate(
                    (api, session) => api.setAvailability(session, week.id, me.id, status),
                    `Marked ${VOTE_LABEL[status]}`,
                  )
                }
              />
            </Card>
          )}

          <Card>
            <CardHead title="Squad response" sub={`${activePlayers.length} active players`} />
            <div className="stat-grid">
              <Stat value={counts.in} label="IN" tone="in" />
              <Stat value={counts.out} label="OUT" tone="out" />
              <Stat value={counts.maybe} label="Maybe" tone="maybe" />
              <Stat value={counts.noVote} label="No vote" />
            </div>
            <div style={{ marginTop: 12 }}>
              <Progress
                value={Math.min(counts.in, MIN_PLAYERS_TO_UNLOCK)}
                max={MIN_PLAYERS_TO_UNLOCK}
              />
              <div className="tiny muted" style={{ marginTop: 6 }}>
                {counts.in >= MIN_PLAYERS_TO_UNLOCK
                  ? 'Team selection is unlocked.'
                  : `${counts.in}/${MIN_PLAYERS_TO_UNLOCK} IN needed to unlock team selection.`}
              </div>
            </div>
          </Card>

          {flagged.length > 0 ? (
            <Card tone="warn">
              <CardHead
                title="Needs review"
                sub="Selected players who changed to OUT after being picked."
              />
              <div className="list">
                {flagged.map((row) => {
                  const player = snapshot.players.find((item) => item.id === row.playerId);
                  return (
                    <div key={row.id} className="list-row flagged">
                      <div className="grow">
                        <div className="list-name">{player?.name ?? 'Unknown player'}</div>
                        <div className="list-meta">
                          Changed to OUT {row.updatedAt ? `· ${new Date(row.updatedAt).toLocaleString()}` : ''}
                        </div>
                      </div>
                      {isAdmin ? (
                        <div className="row" style={{ gap: 6 }}>
                          <Button
                            small
                            full={false}
                            onClick={() =>
                              void mutate(
                                (api, session) => api.resolveReview(session, row.id, 'keep'),
                                'Player kept in the team',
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
                                'Player removed from the team',
                              )
                            }
                          >
                            Remove
                          </Button>
                        </div>
                      ) : (
                        <Pill tone="out">Review</Pill>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
          ) : null}

          <Card>
            <CardHead
              title="Squad votes"
              sub={isAdmin ? 'Tap a player to set their vote.' : 'Live for everyone in the group.'}
            />
            <div className="list">
              {activePlayers.map((player) => {
                const row = rows.find((item) => item.playerId === player.id);
                return (
                  <div
                    key={player.id}
                    className={`list-row ${isAdmin && !locked ? 'selectable' : ''} ${row?.flagged ? 'flagged' : ''}`}
                    onClick={() => {
                      if (isAdmin && !locked) setEditing(player);
                    }}
                    role={isAdmin && !locked ? 'button' : undefined}
                  >
                    <Avatar name={player.name} small captain={player.role === 'captain'} />
                    <div className="grow">
                      <div className="list-name">
                        {player.name}
                        {player.id === me.id ? ' (you)' : ''}
                      </div>
                      <div className="list-meta">
                        <RoleBadge role={player.role} />
                      </div>
                    </div>
                    {row ? (
                      <Pill tone={VOTE_TONE[row.status]}>{VOTE_LABEL[row.status]}</Pill>
                    ) : (
                      <Pill tone="dark">No vote</Pill>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          {isAdmin && canOpenNewWeek ? (
            <Card flat>
              <CardHead
                title="Next week"
                sub={`Open the poll for ${formatWeekRange(nextMonday)}`}
              />
              <Button
                variant="ghost"
                onClick={() =>
                  void mutate((api, session) => api.openPoll(session, nextMonday), 'Poll opened')
                }
              >
                Open poll for next week
              </Button>
            </Card>
          ) : null}
        </>
      )}

      <Sheet
        open={editing !== null}
        title={editing ? `${editing.name}'s vote` : ''}
        onClose={() => setEditing(null)}
      >
        <div className="stack">
          {(['in', 'out', 'maybe'] as VoteStatus[]).map((status) => (
            <Button
              key={status}
              variant={status === 'in' ? 'primary' : status === 'out' ? 'danger' : 'ghost'}
              onClick={() => {
                if (!week || !editing) return;
                void mutate(
                  (api, session) => api.setAvailability(session, week.id, editing.id, status),
                  `${editing.name} marked ${VOTE_LABEL[status]}`,
                );
                setEditing(null);
              }}
            >
              {VOTE_LABEL[status]}
            </Button>
          ))}
          <div className="tiny muted center">
            Admin override for {editing?.name}. Changing a selected player to OUT flags the pick
            for review.
          </div>
        </div>
      </Sheet>

      <div className="tiny muted center">
        {week ? `Poll for ${formatWeekRange(week.weekStart)}` : `Today is ${isoDate(new Date())}`}
      </div>
    </div>
  );
}
