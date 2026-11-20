import { exportKey, generateKeyPair } from './crypto';
import { updatePublicKey } from '../api/auth';

const privateKeyStorage = (phone) => `private_key_${phone}`;
export const hasLocalPrivateKey = (phone) => !!localStorage.getItem(privateKeyStorage(phone));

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
