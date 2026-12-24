import { API_URL } from '../utils/config.js';
import { getSession, setSession } from './session.js';

export class ApiError extends Error {
    constructor(status, code, message) {
        super(message || code);
        this.status = status;
        this.code = code;
    }
}

let refreshing = null; // single-flight: many 401s trigger only one refresh

const refreshTokens = () => {
    const session = getSession();
    if (!session?.refreshToken) return Promise.reject(new ApiError(401, 'no_session'));
    if (refreshing?.session === session) return refreshing.promise;

    const promise = send('/auth/refresh', {
        method: 'POST',
        body: { refreshToken: session.refreshToken },
    }).then(data => {
        if (getSession() !== session) throw new ApiError(401, 'session_changed');
        if (!data?.accessToken || !data?.refreshToken || data.user?.id !== session.user.id) {
            throw new ApiError(502, 'invalid_refresh_response');
        }
        // Keep the session identity stable across rotations so pending requests
        // can distinguish a newer access token from an account change.
        Object.assign(session, {
            accessToken: data.accessToken, refreshToken: data.refreshToken, user: data.user,
        });
        setSession(session);
        return data.accessToken;
    }, error => {
        if (error.status === 401 && getSession() === session) {
            setSession(null);
            throw new ApiError(401, 'session_expired');
        }
        throw error;
    }).finally(() => {
        if (refreshing?.promise === promise) refreshing = null;
    });
    refreshing = { session, promise };
    return promise;
};

async function send(path, { method = 'GET', body, token } = {}) {
    let res;
    try {
        res = await fetch(`${API_URL}${path}`, {
            method,
            signal: AbortSignal.timeout(8_000),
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

    const session = getSession();
    const accessToken = session?.accessToken;
    try {
        return await send(path, { ...rest, token: accessToken });
    } catch (e) {
        if (e.status !== 401 || !session?.refreshToken || getSession() !== session) throw e;
        const token = session.accessToken === accessToken ? await refreshTokens() : session.accessToken;
        if (getSession() !== session) throw new ApiError(401, 'session_changed');
        return send(path, { ...rest, token });
    }
}

export const refreshAccessToken = refreshTokens;
