import { useState } from 'react';
import AuthPage from './components/AuthPage';
import Dashboard from './components/Dashboard';

function App() {
  const [user, setUser] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('chat_current_user') || 'null');
      if (saved) { delete saved.password; delete saved.passwordHash; delete saved.salt; }
      return saved;
    } catch {
      return null;
    }
  });
  const [theme, setTheme] = useState(() => {
    return localStorage.getItem('chat_theme') || 'light';
  });

  const handleLogin = (userData) => {
    setUser(userData);
    localStorage.setItem('chat_current_user', JSON.stringify(userData));
  };

  const handleLogout = () => {
    setUser(null);
    localStorage.removeItem('chat_current_user');
  };

  const toggleTheme = () => {
    setTheme(prev => {
      const newTheme = prev === 'light' ? 'dark' : 'light';
      localStorage.setItem('chat_theme', newTheme);
      return newTheme;
    });
  };

  return (
    <>
      {!user ? (
        <AuthPage onLogin={handleLogin} />
      ) : (
        <Dashboard
          user={user}
          onLogout={handleLogout}
          theme={theme}
          toggleTheme={toggleTheme}
        />
      )}
    </>
  );
}

export default App;