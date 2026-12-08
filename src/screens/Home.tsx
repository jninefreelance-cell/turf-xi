import { Link } from 'react-router-dom';
import { useApp } from '../lib/store';
import {
  Banner,
  Button,
  Card,
  CardHead,
  Pill,
  Progress,
  Segmented,
  Stat,
  WeekStrip,
} from '../components/ui';
import {
  MIN_PLAYERS_TO_UNLOCK,
  countVotes,
  matchForWeek,
  nextActionFor,
  requiresReview,
  selectionState,
  squadSizes,
  summarizeResult,
  teamsForWeek,
  voteFor,
} from '../lib/domain';
import { firstName, formatWeekRange, isoDate, mondayOf } from '../lib/format';
import {
  VOTE_LABEL,
  WEEK_STATUS_LABEL,
  WEEK_STATUS_TONE,
  WEEK_STEP_HINT,
} from '../lib/labels';
import type { VoteStatus } from '../lib/types';

export default function Home() {
  const { snapshot, me, week, mutate } = useApp();
  if (!snapshot || !me) return null;

  const today = isoDate(new Date());
  const weekStart = week?.weekStart ?? mondayOf(new Date());
  const rows = week ? snapshot.availability.filter((row) => row.weekId === week.id) : [];
  const activePlayers = snapshot.players.filter((player) => player.active);
  const counts = countVotes(rows, activePlayers.length);
  const myVote = week ? voteFor(rows, me.id) : null;
  const weekTeams = teamsForWeek(snapshot.teams, week?.id);
  const sizes = squadSizes(snapshot.teams, snapshot.teamMembers, week?.id);
  const match = matchForWeek(snapshot.matches, week?.id);
  const reviewCount = requiresReview(rows).length;
  const selection = selectionState(week, snapshot.teams, rows);
  const names = Object.fromEntries(snapshot.players.map((player) => [player.id, player.name]));
  const locked = week ? week.status === 'frozen' || week.status === 'completed' : false;
  const isAdmin = me.role === 'admin';

  const action = nextActionFor({
    role: me.role,
    week,
    teams: snapshot.teams,
    availability: rows,
    match,
    myVote,
    reviewCount,
  });

  return (
    <div className="stack">
      <section className="hero">
        <div className="hero-eyebrow">{snapshot.group.name}</div>
        <div className="row-between" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <h1 className="hero-title">Hey {firstName(me.name)}</h1>
            <div className="small muted" style={{ marginTop: 4 }}>
              Week of {formatWeekRange(weekStart)}
            </div>
          </div>
          {week ? (
            <Pill tone={WEEK_STATUS_TONE[week.status]}>{WEEK_STATUS_LABEL[week.status]}</Pill>
          ) : (
            <Pill tone="dark">No poll yet</Pill>
          )}
        </div>
        <div style={{ marginTop: 14 }}>
          <WeekStrip weekStart={weekStart} today={today} />
        </div>
        <div className="tiny muted" style={{ marginTop: 10 }}>
          {week ? WEEK_STEP_HINT[week.status] : 'Monday: the admin opens the availability poll.'}
        </div>
      </section>

      <Card tone="accent">
        <div className="row-between" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <div className="card-title">{action.title}</div>
            <div className="card-sub">{action.detail}</div>
          </div>
          <span aria-hidden style={{ fontSize: 20 }}>
            {action.tone === 'warn' ? '⚠️' : action.tone === 'primary' ? '🎯' : '👀'}
          </span>
        </div>
        <div style={{ marginTop: 12 }}>
          <Link to={action.to} className="btn btn-lime">
            {action.cta}
          </Link>
        </div>
      </Card>

      {isAdmin && reviewCount > 0 ? (
        <Banner tone="warn">
          <span>
            <b>{reviewCount} availability review{reviewCount === 1 ? '' : 's'} pending.</b> A
            selected player changed to OUT. Open team selection to adjust.
          </span>
        </Banner>
      ) : null}

      {!week && isAdmin ? (
        <Card>
          <CardHead title="Open the weekly poll" sub="Start the Monday availability poll." />
          <Button
            onClick={() =>
              void mutate((api, session) => api.openPoll(session, weekStart), 'Poll opened')
            }
          >
            Open poll for {formatWeekRange(weekStart)}
          </Button>
        </Card>
      ) : null}

      {week && !locked ? (
        <Card>
          <CardHead
            title="Your availability"
            sub="You can change your vote until Friday."
            action={myVote ? <Pill tone={myVote === 'in' ? 'in' : myVote === 'out' ? 'out' : 'maybe'}>{VOTE_LABEL[myVote]}</Pill> : null}
          />
          <Segmented<VoteStatus>
            value={myVote}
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
      ) : null}

      {week ? (
        <Card>
          <CardHead
            title="Poll snapshot"
            sub={`${counts.in} IN · ${counts.out} OUT · ${counts.maybe} MAYBE · ${counts.noVote} no vote`}
            action={<Link to="/availability" className="btn btn-sm btn-ghost">Open</Link>}
          />
          <div className="stat-grid">
            <Stat value={counts.in} label="IN" tone="in" />
            <Stat value={counts.out} label="OUT" tone="out" />
            <Stat value={counts.maybe} label="Maybe" tone="maybe" />
            <Stat value={counts.noVote} label="No vote" />
          </div>
          <div style={{ marginTop: 12 }}>
            <Progress value={Math.min(counts.in, MIN_PLAYERS_TO_UNLOCK)} max={MIN_PLAYERS_TO_UNLOCK} />
            <div className="tiny muted" style={{ marginTop: 6 }}>
              {selection.unlocked
                ? 'Team selection unlocked — 10+ players are IN.'
                : `${counts.in}/${MIN_PLAYERS_TO_UNLOCK} IN needed to unlock team selection.`}
            </div>
          </div>
        </Card>
      ) : null}

      {weekTeams.length === 2 ? (
        <Card>
          <CardHead
            title="Teams"
            sub={locked ? 'Confirmed for this week' : 'Captains are picking sides'}
            action={
              <Link to={locked ? '/final-teams' : '/teams'} className="btn btn-sm btn-ghost">
                {locked ? 'View' : 'Edit'}
              </Link>
            }
          />
          <div className="list">
            {sizes.map((size) => (
              <div key={size.teamId} className="list-row">
                <div className="grow">
                  <div className="list-name">{size.name}</div>
                  <div className="list-meta">
                    {size.fielded} fielded{size.substitutes > 0 ? ` · ${size.substitutes} sub${size.substitutes === 1 ? '' : 's'}` : ''}
                  </div>
                </div>
                <Pill tone={size.fielded === sizes[0]?.fielded ? 'in' : 'maybe'}>{size.fielded}</Pill>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {match && match.result ? (
        <Card tone="gold">
          <CardHead title="Result" sub={`Recorded ${match.playedOn ?? ''}`} />
          <div className="small" style={{ lineHeight: 1.6 }}>
            {summarizeResult(match.result, snapshot.teams, names)}
          </div>
          <div style={{ marginTop: 12 }}>
            <Link to="/match" className="btn btn-sm btn-ghost">
              Match dashboard
            </Link>
          </div>
        </Card>
      ) : null}

      <div className="two-col">
        <Card flat>
          <div className="stack-sm">
            <Link to="/availability" className="btn btn-ghost">
              🗳️ Availability
            </Link>
            <Link to="/teams" className="btn btn-ghost">
              🧢 Team selection
            </Link>
            <Link to="/final-teams" className="btn btn-ghost">
              ✅ Final teams
            </Link>
          </div>
        </Card>
        <Card flat>
          <div className="stack-sm">
            <Link to="/match" className="btn btn-ghost">
              🏟️ Match dashboard
            </Link>
            <Link to="/history" className="btn btn-ghost">
              📜 Match history
            </Link>
            {isAdmin ? (
              <Link to="/admin" className="btn btn-ghost">
                ⚙️ Admin settings
              </Link>
            ) : null}
          </div>
        </Card>
      </div>

      {!week ? (
        <div className="tiny muted center">
          No poll for this week yet. {isAdmin ? 'Open one above.' : 'The admin will open it on Monday.'}
        </div>
      ) : null}
    </div>
  );
}
