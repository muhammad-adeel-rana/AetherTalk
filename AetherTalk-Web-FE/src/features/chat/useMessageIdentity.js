import { useEffect, useRef } from 'react';
import { importKey, signMessage, verifyMessage } from '../../utils/crypto';
import { getLocalPrivateKey, getPeerKey, savePeerKey } from '../../utils/keys';
import { error, log, warn } from '../../utils/logger';

export function useMessageIdentity(username) {
    const privateKeyRef = useRef(null);

    useEffect(() => {
        let active = true;
        const loadPrivateKey = async () => {
            try {
                const jwk = getLocalPrivateKey(username);
                if (!jwk) return;
                const key = await importKey(JSON.parse(jwk), 'sign');
                if (active) privateKeyRef.current = key;
            } catch (cause) {
                error('Failed to load private key', cause);
            }
        };
        void loadPrivateKey();
        return () => { active = false; privateKeyRef.current = null; };
    }, [username]);

    const sign = async ({ id, text, time }) => {
        if (!privateKeyRef.current) return null;
        try { return await signMessage(privateKeyRef.current, id + text + time); }
        catch (cause) { error('Signing failed', cause); return null; }
    };

    const verify = async (peerId, { id, text, time, signature }) => {
        if (!signature) return false;
        const jwk = getPeerKey(username, peerId)?.publicKey;
        if (!jwk) {
            warn(`Cannot verify ${peerId}: no public key yet`);
            return false;
        }
        try { return await verifyMessage(await importKey(jwk, 'verify'), id + text + time, signature); }
        catch (cause) { error('Verification failed', cause); return false; }
    };

    const learnPeerKey = (peerId, { publicKey, displayName }) => {
        if (publicKey?.kty !== 'RSA') return;
        const known = getPeerKey(username, peerId);
        if (!known) {
            savePeerKey(username, peerId, {
                publicKey,
                displayName: String(displayName || '').slice(0, 60),
                source: 'handshake',
            });
            log(`Stored public key for ${peerId} (first use)`);
        } else if (known.publicKey.n !== publicKey.n) {
            warn(`Public key for ${peerId} differs from the one we trust. Ignoring.`);
        }
    };

    return { sign, verify, learnPeerKey, getPeerName: peerId => getPeerKey(username, peerId)?.displayName };
}
