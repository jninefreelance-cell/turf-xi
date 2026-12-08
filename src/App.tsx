import { useEffect, useState } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppProvider, useApp } from './lib/store';
import Auth from './screens/Auth';
import Onboarding from './screens/Onboarding';
import Home from './screens/Home';
import Availability from './screens/Availability';
import Captains from './screens/Captains';
import Teams from './screens/Teams';
import FinalTeams from './screens/FinalTeams';
import Match from './screens/Match';
import History from './screens/History';
import Admin from './screens/Admin';
import { ROLE_LABEL } from './lib/labels';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function useInstallPrompt() {
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const promptInstall = async () => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === 'accepted') setInstalled(true);
    setPromptEvent(null);
  };

  return { canInstall: Boolean(promptEvent) && !installed, promptInstall };
}

function Header() {
  const { snapshot, me, mode } = useApp();
  const { canInstall, promptInstall } = useInstallPrompt();

  return (
    <header className="topbar">
      <Link to="/" className="brand">
        <span className="brand-mark">🏏</span>
        <span>
          <span className="brand-name">TURF XI</span>
          <span className="brand-sub">{snapshot?.group.name ?? 'Turf cricket'}</span>
        </span>
      </Link>
      <div className="row" style={{ gap: 8 }}>
        {canInstall ? (
          <button type="button" className="install-btn" onClick={() => void promptInstall()}>
            Install
          </button>
        ) : null}
        <span className={`mode-chip ${mode === 'supabase' ? 'live' : ''}`}>
          {mode === 'supabase' ? 'Live' : 'Device'}
        </span>
        {me?.role === 'admin' ? (
          <Link to="/admin" className="icon-btn" aria-label="Admin settings">
            ⚙️
          </Link>
        ) : null}
      </div>
    </header>
  );
}

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: '🏏' },
  { to: '/availability', label: 'Poll', icon: '🗳️' },
  { to: '/teams', label: 'Teams', icon: '👥' },
  { to: '/match', label: 'Match', icon: '🏟️' },
  { to: '/history', label: 'History', icon: '📖' },
];

function BottomNav() {
  const location = useLocation();
  const { me } = useApp();
  const items =
    me?.role === 'admin'
      ? NAV_ITEMS
      : [...NAV_ITEMS, { to: '/admin', label: 'Settings', icon: '⚙️' }];

  return (
    <nav className="bottom-nav" aria-label="Main navigation">
      {items.map((item) => {
        const active =
          item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to);
        return (
          <Link key={item.to} to={item.to} className={`nav-item ${active ? 'on' : ''}`}>
            <span className="nav-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="nav-label">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function Toast() {
  const { toast } = useApp();
  if (!toast) return null;
  return <div className={`toast ${toast.tone === 'error' ? 'error' : ''}`}>{toast.message}</div>;
}

function Loading() {
  return (
    <div className="loading-screen">
      <div className="spinner" />
      <div className="brand-name">TURF XI</div>
      <div className="small muted">Loading your group…</div>
    </div>
  );
}

function Shell() {
  const { status, me, session } = useApp();
  const location = useLocation();

  if (status === 'loading') return <Loading />;
  if (status === 'signed-out') {
    if (location.pathname !== '/login') return <Navigate to="/login" replace />;
    return (
      <>
        <Auth />
        <Toast />
      </>
    );
  }
  if (status === 'onboarding') {
    if (location.pathname !== '/join') return <Navigate to="/join" replace />;
    return (
      <>
        <Onboarding />
        <Toast />
      </>
    );
  }
  if (location.pathname === '/login' || location.pathname === '/join') {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="app-shell">
      <Header />
      <main className="app-main container">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/availability" element={<Availability />} />
          <Route path="/captains" element={<Captains />} />
          <Route path="/teams" element={<Teams />} />
          <Route path="/final-teams" element={<FinalTeams />} />
          <Route path="/match" element={<Match />} />
          <Route path="/history" element={<History />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="*" element={<Home />} />
        </Routes>
        <div className="footer-note">
          {me ? `${me.name} · ${ROLE_LABEL[me.role]}` : ''}
          {session ? ` · ${session.email}` : ''}
        </div>
      </main>
      <BottomNav />
      <Toast />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Shell />
      </AppProvider>
    </BrowserRouter>
  );
}
