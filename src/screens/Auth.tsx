import { useState } from 'react';
import { useApp } from '../lib/store';
import { Banner, Button, Card, Field, Input } from '../components/ui';

export default function Auth() {
  const { api, refresh, mode, modeLabel } = useApp();
  const [tab, setTab] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (tab === 'signin') {
        await api.signIn({ email, password });
      } else {
        await api.signUp({ email, password, displayName });
      }
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not continue.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-hero">
          <div className="auth-logo" aria-hidden>
            🏏
          </div>
          <div className="auth-title">TURF XI</div>
          <div className="auth-tag">Weekly turf cricket, sorted — poll, captains, teams, results.</div>
          <div style={{ marginTop: 10 }}>
            <span className={`mode-chip ${mode === 'supabase' ? 'live' : ''}`}>{modeLabel}</span>
          </div>
        </div>

        <Card>
          <div className="tabs" role="tablist">
            <button
              type="button"
              className={`tab ${tab === 'signin' ? 'on' : ''}`}
              onClick={() => setTab('signin')}
            >
              Sign in
            </button>
            <button
              type="button"
              className={`tab ${tab === 'signup' ? 'on' : ''}`}
              onClick={() => setTab('signup')}
            >
              Register
            </button>
          </div>

          <form className="stack" onSubmit={submit}>
            {tab === 'signup' ? (
              <Field label="Your name">
                <Input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Ravi Kumar"
                  autoComplete="name"
                  required
                />
              </Field>
            ) : null}

            <Field label="Email">
              <Input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                inputMode="email"
                required
              />
            </Field>

            <Field label="Password" hint="At least 6 characters.">
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="••••••••"
                autoComplete={tab === 'signin' ? 'current-password' : 'new-password'}
                minLength={6}
                required
              />
            </Field>

            {error ? <div className="error-text">{error}</div> : null}

            <Button type="submit" disabled={busy}>
              {busy ? 'Please wait…' : tab === 'signin' ? 'Sign in' : 'Create account'}
            </Button>
          </form>

          <div className="divider" style={{ margin: '14px 0' }} />

          <div className="small muted center">
            {tab === 'signin'
              ? 'New here? Register, then join your group with an invitation code.'
              : 'Already registered? Sign in instead.'}
          </div>
        </Card>

        {mode === 'local' ? (
          <div style={{ marginTop: 14 }}>
            <Banner tone="info">
              <span>
                <b>On-device mode.</b> Accounts and match data are stored in this browser only.
                Add Supabase keys in Settings to share one group across all phones.
              </span>
            </Banner>
          </div>
        ) : null}
      </div>
    </div>
  );
}
