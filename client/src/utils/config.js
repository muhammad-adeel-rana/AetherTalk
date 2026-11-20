// Central runtime configuration (override via client/.env, see .env.example)
const env = import.meta.env;

export const IS_DEV = env.DEV;

// If VITE_PEER_HOST is empty we fall back to the public PeerJS cloud server.
export const PEER_SERVER = env.VITE_PEER_HOST
    ? {
        host: env.VITE_PEER_HOST,
        port: Number(env.VITE_PEER_PORT) || (env.VITE_PEER_SECURE === 'true' ? 443 : 9000),
        path: env.VITE_PEER_PATH || '/myapp',
        secure: env.VITE_PEER_SECURE === 'true',
    }
    : {};

const DEFAULT_ICE = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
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
