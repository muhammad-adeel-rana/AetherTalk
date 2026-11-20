import { API_URL } from '../utils/config';
import { getSession, setSession } from './session';

export class ApiError extends Error {
    constructor(status, code, message) {
        super(message || code);
        this.status = status;
        this.code = code;
    }
}

let refreshing = null; // single-flight: many 401s trigger only one refresh

const refreshTokens = () => {
    if (!refreshing) {
        const s = getSession();
        refreshing = (async () => {
            if (!s?.refreshToken) throw new ApiError(401, 'no_session');
            const res = await fetch(`${API_URL}/auth/refresh`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ refreshToken: s.refreshToken }),
            });
            if (!res.ok) {
                setSession(null); // refresh token expired/revoked -> force re-login
                throw new ApiError(401, 'session_expired');
            }
            const data = await res.json();
            setSession({ ...s, accessToken: data.accessToken, refreshToken: data.refreshToken, user: data.user });
            return data.accessToken;
        })().finally(() => { refreshing = null; });
    }
    return refreshing;
};

async function send(path, { method = 'GET', body, token } = {}) {
    let res;
    try {
        res = await fetch(`${API_URL}${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new ApiError(0, 'network_error', 'Cannot reach the server. Is it running?');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error || 'error', data?.message || data?.issues?.[0]?.message);
    return data;
}

export async function request(path, opts = {}) {
    const { auth = true, ...rest } = opts;
    if (!auth) return send(path, rest);

    const s = getSession();
    try {
        return await send(path, { ...rest, token: s?.accessToken });
    } catch (e) {
        if (e.status !== 401 || !s?.refreshToken) throw e;
        const token = await refreshTokens();
        return send(path, { ...rest, token });
    }
}

export const refreshAccessToken = refreshTokens;
