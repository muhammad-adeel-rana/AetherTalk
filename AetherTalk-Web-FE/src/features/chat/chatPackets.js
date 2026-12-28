import CryptoJS from 'crypto-js';

// The current wire format uses a shared demo key. See the project launch scope.
const DEMO_KEY = 'my-super-secret-demo-key';

export const encodeMessage = packet => CryptoJS.AES.encrypt(JSON.stringify(packet), DEMO_KEY).toString();

export function decodeChatPacket(payload, via) {
    if (typeof payload !== 'string') return null;
    try {
        if (via === 'p2p' && payload.startsWith('{')) {
            return { channel: 'control', packet: JSON.parse(payload) };
        }

        const text = CryptoJS.AES.decrypt(payload, DEMO_KEY).toString(CryptoJS.enc.Utf8);
        const packet = text ? JSON.parse(text) : null;
        if (!packet || typeof packet !== 'object') return null;
        if (via === 'relay' && (packet.groupId || !['msg', 'delete'].includes(packet.type))) return null;
        return { channel: 'message', packet };
    } catch {
        return null;
    }
}

export const isMessageId = id => typeof id === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
