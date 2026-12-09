import { useState } from 'react';
import { useApp } from '../lib/store';
import {
  Avatar,
  Banner,
  Button,
  Card,
  CardHead,
  Field,
  Input,
  Pill,
  RoleBadge,
  Select,
} from '../components/ui';
import { ROLE_LABEL } from '../lib/labels';
import { formatDateTime } from '../lib/format';
import type { Role } from '../lib/types';

const INVITE_ROLES: Role[] = ['player', 'captain', 'scorer'];
const ALL_ROLES: Role[] = ['admin', 'captain', 'player', 'scorer'];

export default function Admin() {
  const { session, snapshot, me, mutate, mode, modeLabel, notify, signOut } = useApp();
  const [inviteRole, setInviteRole] = useState<Role>('player');
  const [newPlayer, setNewPlayer] = useState('');
  const [groupName, setGroupName] = useState(snapshot?.group.name ?? '');
  const [lastCode, setLastCode] = useState<string | null>(null);

  if (!snapshot || !session || !me) return null;

  const isAdmin = me.role === 'admin';
  const openInvites = snapshot.invitations.filter((invite) => !invite.usedBy);
  const usedInvites = snapshot.invitations.filter((invite) => invite.usedBy);

  const copyCode = (code: string) => {
    setLastCode(code);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).then(
        () => notify('Invitation code copied'),
        () => notify('Copy the code manually', 'error'),
      );
    } else {
      notify(`Invitation code: ${code}`);
    }
  };

  return (
    <div className="stack">
      <div className="section-title">Admin settings</div>

      {!isAdmin ? (
        <Banner tone="warn">
          <span>
            <b>Read-only.</b> Only admins can change group settings, invitations and player roles.
          </span>
        </Banner>
      ) : null}

      <Card>
        <CardHead title="Your account" sub={`${session.email} · ${ROLE_LABEL[me.role]}`} />
        <div className="row">
          <Avatar name={me.name} captain={me.role === 'captain'} />
          <div className="grow">
            <div className="list-name">{me.name}</div>
            <div className="list-meta">{ROLE_LABEL[me.role]}</div>
          </div>
          <RoleBadge role={me.role} />
        </div>
        <div style={{ marginTop: 14 }}>
          <Button variant="ghost" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </Card>

      <Card>
        <CardHead title="Group" sub="Only your turf group can see this data." />
        <Field label="Group name">
          <Input
            value={groupName}
            onChange={(event) => setGroupName(event.target.value)}
            disabled={!isAdmin}
            maxLength={60}
          />
        </Field>
        {isAdmin ? (
          <Button
            variant="primary"
            disabled={!groupName.trim() || groupName.trim() === snapshot.group.name}
            onClick={() =>
              void mutate(
                (adapter, current) => adapter.renameGroup(current, groupName.trim()),
                'Group name updated',
              )
            }
          >
            Save group name
          </Button>
        ) : null}
      </Card>

      <Card>
        <CardHead
          title="Invitations"
          sub="Share a code so players can join. Each code works once."
          action={<Pill tone={openInvites.length ? 'live' : 'dark'}>{openInvites.length} open</Pill>}
        />
        {isAdmin ? (
          <div className="stack-sm">
            <Field label="Role for this invitation">
              <Select
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as Role)}
              >
                {INVITE_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABEL[role]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              onClick={() =>
                void mutate(
                  async (adapter, current) => {
                    const invite = await adapter.createInvitation(current, inviteRole);
                    setLastCode(invite.code);
                    return invite;
                  },
                  'Invitation created',
                )
              }
            >
              Create invitation code
            </Button>
          </div>
        ) : null}

        {lastCode ? (
          <div className="banner info" style={{ marginTop: 12 }}>
            <span>
              New code <span className="code">{lastCode}</span>
            </span>
          </div>
        ) : null}

        <div className="list" style={{ marginTop: 12 }}>
          {openInvites.length === 0 ? (
            <div className="tiny muted">No open invitations.</div>
          ) : (
            openInvites.map((invite) => (
              <div key={invite.id} className="list-row">
                <div className="grow">
                  <div className="code">{invite.code}</div>
                  <div className="list-meta">
                    {ROLE_LABEL[invite.role]} · expires {formatDateTime(invite.expiresAt)}
                  </div>
                </div>
                <Button small variant="ghost" full={false} onClick={() => copyCode(invite.code)}>
                  Copy
                </Button>
                {isAdmin ? (
                  <Button
                    small
                    variant="danger"
                    full={false}
                    onClick={() =>
                      void mutate(
                        (adapter, current) => adapter.revokeInvitation(current, invite.id),
                        'Invitation revoked',
                      )
                    }
                  >
                    Revoke
                  </Button>
                ) : null}
              </div>
            ))
          )}
        </div>

        {usedInvites.length > 0 ? (
          <div className="tiny muted" style={{ marginTop: 10 }}>
            {usedInvites.length} invitation{usedInvites.length === 1 ? '' : 's'} already used.
          </div>
        ) : null}
      </Card>

      <Card>
        <CardHead title="Players" sub={`${snapshot.players.length} in the group`} />
        {isAdmin ? (
          <div className="stack-sm">
            <Field label="Add a player without an account" hint="They can be picked in teams; an invitation links their login later.">
              <Input
                value={newPlayer}
                onChange={(event) => setNewPlayer(event.target.value)}
                placeholder="Player name"
                maxLength={40}
              />
            </Field>
            <Button
              variant="ghost"
              disabled={!newPlayer.trim()}
              onClick={() =>
                void mutate(
                  async (adapter, current) => {
                    await adapter.addPlayer(current, newPlayer.trim());
                    setNewPlayer('');
                  },
                  'Player added',
                )
              }
            >
              Add player
            </Button>
          </div>
        ) : null}

        <div className="list" style={{ marginTop: 12 }}>
          {snapshot.players.map((player) => (
            <div key={player.id} className="list-row">
              <Avatar name={player.name} small captain={player.role === 'captain'} />
              <div className="grow">
                <div className="list-name">{player.name}</div>
                <div className="list-meta">
                  {player.userId ? 'Has login' : 'Roster only'}
                  {player.active ? '' : ' · inactive'}
                </div>
              </div>
              {/*
                update_player() refuses any role but 'player' for a roster-only
                entry, so the role picker is only offered for a player who has a
                login. Guests keep the read-only badge.
              */}
              {isAdmin && player.userId ? (
                <div className="row" style={{ gap: 6 }}>
                  <Select
                    value={player.role}
                    aria-label={`Role for ${player.name}`}
                    onChange={(event) =>
                      void mutate(
                        (adapter, current) =>
                          adapter.updatePlayer(current, player.id, {
                            role: event.target.value as Role,
                          }),
                        'Role updated',
                      )
                    }
                  >
                    {ALL_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {ROLE_LABEL[role]}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : (
                <RoleBadge role={player.role} />
              )}
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <CardHead title="Data & connection" sub={modeLabel} />
        {mode === 'supabase' ? (
          <div className="small" style={{ lineHeight: 1.7 }}>
            Connected to Supabase: authentication, database and realtime updates are shared across
            devices, protected by Row Level Security.
          </div>
        ) : (
          <div className="small" style={{ lineHeight: 1.7 }}>
            Data is stored only in this browser. Add <span className="code">VITE_SUPABASE_URL</span>{' '}
            and <span className="code">VITE_SUPABASE_ANON_KEY</span> (or connect Supabase in
            Settings) and run the SQL in{' '}
            <span className="code">supabase/migrations/0001_init.sql</span> to switch to shared
            logins, database and realtime updates.
          </div>
        )}
        {mode === 'local' ? (
          <div style={{ marginTop: 12 }}>
            <Button
              variant="danger"
              onClick={() => {
                void (async () => {
                  const { resetLocalData } = await import('../lib/db/local');
                  resetLocalData();
                  await signOut();
                })();
              }}
            >
              Erase on-device data
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
