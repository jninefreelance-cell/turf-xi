import { useState } from 'react';
import { useApp } from '../lib/store';
import { Banner, Button, Card, CardHead, Field, Input } from '../components/ui';

export default function Onboarding() {
  const { api, refresh, session, mode, signOut } = useApp();
  const [code, setCode] = useState('');
  const [groupName, setGroupName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'join' | 'create' | null>(null);

  async function join(event: React.FormEvent) {
    event.preventDefault();
    if (!session) return;
    setError(null);
    setBusy('join');
    try {
      await api.joinWithCode(session, code);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not join the group.');
    } finally {
      setBusy(null);
    }
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!session) return;
    setError(null);
    setBusy('create');
    try {
      await api.createGroup(session, groupName);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the group.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card stack">
        <div className="auth-hero">
          <div className="auth-logo" aria-hidden>
            🏏
          </div>
          <div className="auth-title" style={{ fontSize: 22 }}>
            Join your group
          </div>
          <div className="auth-tag">
            Signed in as {session?.displayName ?? session?.email ?? 'player'}
          </div>
        </div>

        {error ? <Banner tone="warn">{error}</Banner> : null}

        <Card>
          <CardHead
            title="I have an invitation code"
            sub="Ask the admin for the 6-character code."
          />
          <form className="stack" onSubmit={join}>
            <Field label="Invitation code">
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="ABC123"
                className="mono"
                maxLength={12}
                autoCapitalize="characters"
                required
              />
            </Field>
            <Button type="submit" disabled={busy !== null || code.trim().length < 4}>
              {busy === 'join' ? 'Joining…' : 'Join group'}
            </Button>
          </form>
        </Card>

        <Card>
          <CardHead
            title="Start a new group"
            sub="You become the admin and can invite the squad."
          />
          <form className="stack" onSubmit={create}>
            <Field label="Group name">
              <Input
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
                placeholder="Sunday Turf XI"
                maxLength={40}
                required
              />
            </Field>
            <Button type="submit" variant="ghost" disabled={busy !== null || groupName.trim().length < 2}>
              {busy === 'create' ? 'Creating…' : 'Create group'}
            </Button>
          </form>
        </Card>

        {mode === 'local' ? (
          <Banner tone="info">
            <span>
              <b>On-device mode.</b> A group created here lives in this browser. To share it with
              the squad, connect Supabase in Settings and sign in again.
            </span>
          </Banner>
        ) : null}

        <Button variant="ghost" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </div>
  );
}
