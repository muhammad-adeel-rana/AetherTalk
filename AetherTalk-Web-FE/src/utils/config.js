// Central runtime configuration (override via AetherTalk-Web-FE/.env, see .env.example)
const env = import.meta.env ?? {};

export const IS_DEV = env.DEV;

// Defaults point at the AetherTalk server on the same host that served the page,
// so it works on localhost AND from a phone on the LAN with no configuration.
const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
const secure = env.VITE_API_SECURE === 'true';
const sameOrigin = env.VITE_SAME_ORIGIN === 'true';
const pageUrl = new URL(typeof window !== 'undefined' ? window.location.href : 'http://localhost');
const peerSecure = env.VITE_PEER_SECURE !== undefined
    ? env.VITE_PEER_SECURE === 'true'
    : sameOrigin && pageUrl.protocol === 'https:';

export const API_URL = (env.VITE_API_URL || (sameOrigin ? '/api' : `${secure ? 'https' : 'http'}://${host}:4100`)).replace(/\/+$/, '');
export const WS_URL = new URL(`${API_URL}/ws`, pageUrl).href.replace(/^http/, 'ws');

export const PEER_SERVER = {
    host: env.VITE_PEER_HOST || host,
    port: Number(env.VITE_PEER_PORT) || (sameOrigin
        ? Number(pageUrl.port) || (peerSecure ? 443 : 80)
        : peerSecure ? 443 : 9000),
    path: env.VITE_PEER_PATH || '/myapp',
    secure: peerSecure,
};

const STUN_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
];
const DEFAULT_ICE = sameOrigin ? STUN_SERVERS : [
    ...STUN_SERVERS,
    {
        urls: [
            'turn:openrelay.metered.ca:80',
            'turn:openrelay.metered.ca:443?transport=tcp',
        ],
        username: 'openrelayproject',
        credential: 'openrelayproject',
    },
];

// Optionally supply your own list as JSON: VITE_ICE_SERVERS='[{"urls":"turn:..."}]'
export const ICE_SERVERS = (() => {
    try {
        return env.VITE_ICE_SERVERS ? JSON.parse(env.VITE_ICE_SERVERS) : DEFAULT_ICE;
    } catch {
        return DEFAULT_ICE;
    }
})();

export const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB (base64-over-JSON is wasteful; real binary later)
