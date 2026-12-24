import { exportKey, generateKeyPair } from './crypto';
import { updatePublicKey } from '../api/auth';
import { error } from './logger';

const privateKeyStorage = (phone) => `private_key_${phone}`;
export const hasLocalPrivateKey = (phone) => !!localStorage.getItem(privateKeyStorage(phone));
export const getLocalPrivateKey = (phone) => localStorage.getItem(privateKeyStorage(phone));

const peerKeysStorage = (phone) => `peer_keys_${phone}`;
const getPeerKeys = (phone) => {
    try { return JSON.parse(localStorage.getItem(peerKeysStorage(phone)) || '{}'); }
    catch { return {}; }
};
export const getPeerKey = (phone, peerId) => getPeerKeys(phone)[peerId];

export const savePeerKey = (phone, peerId, entry) => {
    const keys = getPeerKeys(phone);
    keys[peerId] = entry;
    try { localStorage.setItem(peerKeysStorage(phone), JSON.stringify(keys)); }
    catch (e) { error('Could not store peer key', e); }
};

export const generateAndStoreKeys = async (phone) => {
    const keyPair = await generateKeyPair();
    const publicKey = await exportKey(keyPair.publicKey);
    // TODO(Phase 2): protect the private key (non-extractable IndexedDB key + passphrase-wrapped backup)
    localStorage.setItem(privateKeyStorage(phone), JSON.stringify(await exportKey(keyPair.privateKey)));
    return publicKey;
};

// First login on a new device: no private key here, so create one and publish the new public key.
// (Old signatures from other devices will not verify against it until multi-device keys exist.)
export const ensureDeviceKeys = async (session) => {
    if (hasLocalPrivateKey(session.user.phone)) return session.user.publicKey;
    const publicKey = await generateAndStoreKeys(session.user.phone);
    await updatePublicKey(publicKey);
    return publicKey;
};
