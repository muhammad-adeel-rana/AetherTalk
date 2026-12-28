import { useState, useEffect } from 'react';
import AuthPage from './pages/AuthPage';
import DashboardPage from './pages/DashboardPage';
import { getSession, setSession, onSessionChange } from './api/session';
import { logout as apiLogout } from './api/auth';

// The app-level user shape used by the UI. `username` is the phone (storage key), `peerId` the WebRTC identity.
const toAppUser = (u) => ({
  id: u.id,
  phone: u.phone,
  username: u.phone,
  displayName: u.displayName,
  peerId: `phone-${u.phone}`,
  publicKey: u.publicKey,
});

function App() {
  const [user, setUser] = useState(() => {
    const s = getSession();
    return s?.user ? toAppUser(s.user) : null;
  });
  const [theme, setTheme] = useState(() => localStorage.getItem('chat_theme') || 'light');

  // Keep UI in sync with the session (e.g. forced logout when a refresh token expires)
  useEffect(() => onSessionChange((s) => setUser(s?.user ? toAppUser(s.user) : null)), []);

  const handleLogin = (session) => setSession(session);

  const handleLogout = async () => {
    const s = getSession();
    setSession(null);
    if (s?.refreshToken) apiLogout(s.refreshToken).catch(() => { /* best effort */ });
  };

  const toggleTheme = () => {
    setTheme(prev => {
      const next = prev === 'light' ? 'dark' : 'light';
      localStorage.setItem('chat_theme', next);
      return next;
    });
  };

  return user
    ? <DashboardPage key={user.id} user={user} onLogout={handleLogout} theme={theme} toggleTheme={toggleTheme} />
    : <AuthPage onLogin={handleLogin} />;
}

export default App;
