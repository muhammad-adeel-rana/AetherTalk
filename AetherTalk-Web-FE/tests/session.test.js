import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { refreshAccessToken, request } from '../src/api/client.js';
import { getSession, setSession } from '../src/api/session.js';

const startSession = () => ({
    user: { id: 'alice' },
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
});
const rotated = { user: { id: 'alice' }, accessToken: 'new-access', refreshToken: 'new-refresh' };

afterEach(() => setSession(null));

test('refreshes once for concurrent requests with an expired access token', async ({ mock }) => {
    setSession(startSession());
    let refreshes = 0;
    mock.method(globalThis, 'fetch', async (url, options) => {
        if (url.endsWith('/auth/refresh')) {
            refreshes++;
            return Response.json(rotated);
        }
        if (options.headers.authorization === 'Bearer new-access') return Response.json({ ok: true });
        return Response.json({ error: 'unauthorized' }, { status: 401 });
    });

    assert.deepEqual(await Promise.all([request('/me'), request('/me')]), [{ ok: true }, { ok: true }]);
    assert.equal(refreshes, 1);
});

test('a refresh that completes after logout cannot restore the session', async ({ mock }) => {
    setSession(startSession());
    let complete;
    const response = new Promise(resolve => { complete = resolve; });
    mock.method(globalThis, 'fetch', () => response);

    const pending = refreshAccessToken();
    setSession(null);
    complete(Response.json(rotated));

    await assert.rejects(pending, { code: 'session_changed' });
    assert.equal(getSession(), null);
});

test('keeps the session on transient refresh failures and clears it on rejection', async ({ mock }) => {
    const session = startSession();
    setSession(session);
    let status = 503;
    mock.method(globalThis, 'fetch', async () => Response.json({}, { status }));

    await assert.rejects(refreshAccessToken(), { status: 503 });
    assert.equal(getSession(), session);

    status = 401;
    await assert.rejects(refreshAccessToken(), { code: 'session_expired' });
    assert.equal(getSession(), null);
});
