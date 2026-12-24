// Holds the logged-in session: { accessToken, refreshToken, user }.
// NOTE: localStorage is acceptable for this learning project; production would use
// httpOnly cookies for the refresh token.
const KEY = 'aether_session';
let session = null;
const listeners = new Set();

try { session = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { session = null; }

export const getSession = () => session;

export const setSession = (next) => {
    session = next;
    try {
        if (next) localStorage.setItem(KEY, JSON.stringify(next));
        else localStorage.removeItem(KEY);
    } catch { /* storage unavailable */ }
    listeners.forEach(fn => fn(session));
};

export const onSessionChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
