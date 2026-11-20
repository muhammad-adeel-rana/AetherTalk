import { useState, useEffect, useRef } from 'react';
import Peer from 'peerjs';
import CryptoJS from 'crypto-js';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import { importKey, signMessage, verifyMessage, bufferToBase64, base64ToBuffer } from '../utils/crypto';
import { PEER_SERVER, ICE_SERVERS, IS_DEV, MAX_FILE_SIZE } from '../utils/config';
import { getRouteInfo } from '../utils/connectionStats';
import { log, warn, error } from '../utils/logger';
import { lookupUser } from '../api/auth';
import { ApiError } from '../api/client';
import { normalizePhone } from '../utils/phone';

// TODO(Phase 2): a hardcoded shared key is NOT real end-to-end encryption.
// It is kept only until per-conversation keys (ECDH + AES-GCM) replace it.
const SECRET_KEY = "my-super-secret-demo-key";

const CONNECT_TIMEOUT = 15000; // ms to wait for a data channel to open
const POLL_INTERVAL = 10000;
const FILE_CHUNK_SIZE = 16 * 1024;
const BUFFER_HIGH_WATER = 1024 * 1024; // pause sending when >1MB queued in the data channel

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const nowTime = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---------- local persistence helpers ----------
const loadChatData = (username) => {
    try {
        const saved = JSON.parse(localStorage.getItem(`chat_data_${username}`) || 'null');
        if (!saved) return { contacts: [], chats: {} };
        // Blob URLs do not survive a reload, and "sending" can never be resumed.
        const chats = Object.fromEntries(Object.entries(saved.chats || {}).map(([k, msgs]) => [
            k,
            msgs.map(m => ({
                ...m,
                fileUrl: null,
                status: m.status === 'sending' ? 'failed' : m.status,
            })),
        ]));
        return { contacts: saved.contacts || [], chats };
    } catch (e) {
        error('Failed to load chat data', e);
        return { contacts: [], chats: {} };
    }
};

// Trust-on-first-use store of other peers' public keys (learned via handshake)
const peerKeysKey = (username) => `peer_keys_${username}`;
const getPeerKeys = (username) => {
    try { return JSON.parse(localStorage.getItem(peerKeysKey(username)) || '{}'); } catch { return {}; }
};
const savePeerKey = (username, peerId, entry) => {
    const all = getPeerKeys(username);
    all[peerId] = entry;
    try { localStorage.setItem(peerKeysKey(username), JSON.stringify(all)); } catch (e) { error('Could not store peer key', e); }
};

const Dashboard = ({ user, onLogout, theme, toggleTheme }) => {
    const [contacts, setContacts] = useState(() => loadChatData(user.username).contacts);
    const [chats, setChats] = useState(() => loadChatData(user.username).chats);
    const [activeContactId, setActiveContactId] = useState(null);

    // Connection state is tracked PER contact (not one global value)
    const [connStatus, setConnStatus] = useState({});   // peerId -> connected|connecting|disconnected|error
    const [routeInfo, setRouteInfo] = useState({});     // peerId -> { route: 'direct'|'relay', ... }
    const [signalingStatus, setSignalingStatus] = useState('connecting'); // connecting|online|error

    const peerRef = useRef(null);
    const connectionsRef = useRef({});          // peerId -> DataConnection
    const privateKeyRef = useRef(null);
    const activeIdRef = useRef(null);
    const contactsRef = useRef(contacts);
    const handlerRef = useRef(null);            // always points at the latest incoming-message handler
    const transfersRef = useRef({});            // incoming file transfers

    // Keep refs in sync so long-lived PeerJS callbacks never see stale state
    useEffect(() => { activeIdRef.current = activeContactId; }, [activeContactId]);
    useEffect(() => { contactsRef.current = contacts; }, [contacts]);

    const setStatus = (peerId, status) =>
        setConnStatus(prev => (prev[peerId] === status ? prev : { ...prev, [peerId]: status }));

    // Load private key
    useEffect(() => {
        (async () => {
            const keyJwkStr = localStorage.getItem(`private_key_${user.username}`);
            if (!keyJwkStr) return;
            try {
                privateKeyRef.current = await importKey(JSON.parse(keyJwkStr), "sign");
                log("Private key loaded");
            } catch (e) {
                error("Failed to load private key", e);
            }
        })();
    }, [user.username]);

    // Persist (file URLs are never persisted)
    useEffect(() => {
        try {
            const safeChats = Object.fromEntries(Object.entries(chats).map(([k, msgs]) => [
                k, msgs.map(m => (m.fileUrl ? { ...m, fileUrl: null } : m)),
            ]));
            localStorage.setItem(`chat_data_${user.username}`, JSON.stringify({ contacts, chats: safeChats }));
        } catch (e) {
            error('Could not save chat data (storage full?)', e);
        }
    }, [contacts, chats, user.username]);

    // ---------- message state helpers ----------
    const setMsgStatus = (chatId, msgId, status) =>
        setChats(prev => ({
            ...prev,
            [chatId]: (prev[chatId] || []).map(m => (m.id === msgId ? { ...m, status } : m)),
        }));

    const updateContactLastMessage = (contactId, text, time, msgId) =>
        setContacts(prev => prev.map(c => (c.id === contactId
            ? { ...c, lastMessage: text, lastMessageTime: time, lastMessageId: msgId }
            : c)));

    // ---------- connection management ----------
    const refreshRoute = (conn) => {
        setTimeout(async () => {
            const info = await getRouteInfo(conn.peerConnection);
            if (info && connectionsRef.current[conn.peer] === conn) {
                log(`Route to ${conn.peer}:`, info);
                setRouteInfo(prev => ({ ...prev, [conn.peer]: info }));
            }
        }, 800);
    };

    const sendHandshake = (conn) => {
        if (!user.publicKey) return;
        conn.send(JSON.stringify({
            type: 'handshake',
            publicKey: user.publicKey,
            username: user.username,
            displayName: user.displayName || user.username,
        }));
    };

    const dropConnection = (conn, status) => {
        // Only touch shared state if this conn is still the current one (glare-safe)
        if (connectionsRef.current[conn.peer] === conn) {
            delete connectionsRef.current[conn.peer];
            setStatus(conn.peer, status);
            setRouteInfo(prev => {
                if (!prev[conn.peer]) return prev;
                const next = { ...prev };
                delete next[conn.peer];
                return next;
            });
        }
        // Abort half-received files from this peer
        Object.entries(transfersRef.current).forEach(([id, t]) => {
            if (t.from === conn.peer) delete transfersRef.current[id];
        });
    };

    const setupConnection = (conn) => {
        const peerId = conn.peer;
        connectionsRef.current[peerId] = conn;
        conn._startedAt = Date.now();
        setStatus(peerId, conn.open ? 'connected' : 'connecting');

        const onOpen = () => {
            if (connectionsRef.current[peerId] !== conn) return; // superseded by a newer connection
            log(`Connection to ${peerId} open`);
            setStatus(peerId, 'connected');
            try { sendHandshake(conn); } catch (e) { error('Handshake failed', e); }
            refreshRoute(conn);
        };

        conn.on('open', onOpen);
        if (conn.open) onOpen();

        conn.on('data', (payload) => handlerRef.current?.(peerId, payload));

        conn.on('close', () => {
            log(`Connection to ${peerId} closed`);
            dropConnection(conn, 'disconnected');
        });

        conn.on('error', (err) => {
            error("Connection error:", err);
            dropConnection(conn, 'error');
            try { conn.close(); } catch { /* already closed */ }
        });
    };

    // Returns an open or in-progress connection, creating one if needed. null if signaling isn't ready.
    const ensureConnection = (peerId) => {
        const peer = peerRef.current;
        if (!peer || !peer.open || peer.destroyed) return null;

        const existing = connectionsRef.current[peerId];
        if (existing) {
            if (existing.open) return existing;
            if (Date.now() - existing._startedAt < CONNECT_TIMEOUT) return existing; // still negotiating
            warn(`Connection to ${peerId} timed out, retrying`);
            const stale = existing;
            dropConnection(stale, 'disconnected');
            try { stale.close(); } catch { /* ignore */ }
        }

        const conn = peer.connect(peerId, { reliable: true });
        setupConnection(conn);
        return conn;
    };

    // Resolve with an OPEN connection, or null if it cannot be established in time
    const whenOpen = async (peerId, timeout = CONNECT_TIMEOUT) => {
        const deadline = Date.now() + timeout;
        if (!ensureConnection(peerId)) return null;
        while (Date.now() < deadline) {
            const c = connectionsRef.current[peerId];
            if (c?.open) return c;
            if (!c) return null; // connection failed / was dropped
            await sleep(150);
        }
        return null;
    };

    // Auto-connect to the active chat (and its members for groups) + keep retrying
    useEffect(() => {
        if (!activeContactId) return;

        const targets = () => {
            const c = contactsRef.current.find(x => x.id === activeContactId);
            return c?.isGroup ? c.members.filter(m => m !== user.peerId) : [activeContactId];
        };
        const connectAll = () => targets().forEach(id => {
            const c = connectionsRef.current[id];
            if (!c || !c.open) ensureConnection(id);
        });

        connectAll();
        const interval = setInterval(connectAll, POLL_INTERVAL);
        return () => clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeContactId]);

    // ---------- PeerJS lifecycle ----------
    useEffect(() => {
        let cancelled = false;
        let peer = null;
        let retryTimer = null;
        let attempts = 0;

        const scheduleRetry = (reason, maxAttempts) => {
            if (cancelled) return;
            attempts++;
            if (maxAttempts && attempts > maxAttempts) {
                error(`Giving up: ${reason}`);
                setSignalingStatus('error');
                return;
            }
            const delay = Math.min(2000 * 2 ** (attempts - 1), 30000);
            warn(`${reason}. Re-initialising in ${delay}ms (attempt ${attempts})`);
            clearTimeout(retryTimer);
            retryTimer = setTimeout(init, delay);
        };

        const init = () => {
            if (cancelled) return;
            if (peer && !peer.destroyed) peer.destroy();
            setSignalingStatus('connecting');

            peer = new Peer(user.peerId, {
                ...PEER_SERVER,
                debug: IS_DEV ? 1 : 0,
                config: { iceServers: ICE_SERVERS, iceCandidatePoolSize: 10 },
            });
            peerRef.current = peer;
            const thisPeer = peer;

            thisPeer.on('open', (id) => {
                log('My Peer ID:', id);
                attempts = 0;
                setSignalingStatus('online');
                const active = activeIdRef.current;
                if (active) {
                    const c = contactsRef.current.find(x => x.id === active);
                    (c?.isGroup ? c.members.filter(m => m !== user.peerId) : [active]).forEach(ensureConnection);
                }
            });

            thisPeer.on('connection', (conn) => {
                log("Incoming connection from:", conn.peer);
                const existing = connectionsRef.current[conn.peer];
                if (existing) {
                    if (existing.open) {
                        conn.close(); // already connected
                        return;
                    }
                    // Glare: both sides dialled at once. The side with the smaller ID keeps its outgoing connection.
                    if (user.peerId < conn.peer) {
                        warn(`Glare with ${conn.peer}: keeping our outgoing connection`);
                        conn.close();
                        return;
                    }
                    warn(`Glare with ${conn.peer}: accepting incoming, dropping our outgoing`);
                    try { existing.close(); } catch { /* ignore */ }
                }
                setupConnection(conn);
            });

            thisPeer.on('disconnected', () => {
                if (cancelled || thisPeer.destroyed) return;
                warn('Lost signaling connection, reconnecting…');
                setSignalingStatus('connecting');
                setTimeout(() => {
                    if (!cancelled && !thisPeer.destroyed) {
                        try { thisPeer.reconnect(); } catch { scheduleRetry('reconnect failed'); }
                    }
                }, 2000);
            });

            thisPeer.on('error', (err) => {
                error("PeerJS error:", err.type, err.message);
                if (err.type === 'peer-unavailable') {
                    // The *target* is offline. Fail that attempt quickly instead of waiting for the timeout.
                    const m = /peer (\S+)/.exec(err.message || '');
                    const target = m && m[1];
                    const c = target && connectionsRef.current[target];
                    if (c && !c.open) {
                        dropConnection(c, 'disconnected');
                        try { c.close(); } catch { /* ignore */ }
                    }
                } else if (err.type === 'unavailable-id') {
                    // Our ID is still held (old tab / React dev remount). Retry a few times.
                    scheduleRetry(`ID ${user.peerId} is taken`, 6);
                } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
                    setSignalingStatus('error');
                    if (thisPeer.destroyed) scheduleRetry('signaling unreachable');
                }
            });
        };

        init();

        const connections = connectionsRef.current;
        return () => {
            cancelled = true;
            clearTimeout(retryTimer);
            if (peer && !peer.destroyed) peer.destroy();
            Object.values(connections).forEach(c => { try { c.close(); } catch { /* ignore */ } });
            connectionsRef.current = {};
            peerRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user.peerId]);

    // ---------- verification ----------
    const verifyFrom = async (peerId, id, text, time, signature) => {
        if (!signature) return false;
        let keyJwk = getPeerKeys(user.username)[peerId]?.publicKey;
        if (!keyJwk) {
            // Fallback: account created in this same browser
            const allUsers = JSON.parse(localStorage.getItem('chat_users') || '{}');
            keyJwk = Object.values(allUsers).find(u => u.peerId === peerId)?.publicKey;
        }
        if (!keyJwk) {
            warn(`Cannot verify ${peerId}: no public key yet`);
            return false;
        }
        try {
            const publicKey = await importKey(keyJwk, "verify");
            return await verifyMessage(publicKey, id + text + time, signature);
        } catch (e) {
            error("Verification failed", e);
            return false;
        }
    };

    // ---------- incoming ----------
    const parsePlain = (payload) => {
        if (typeof payload !== 'string' || !payload.startsWith('{')) return null;
        try { return JSON.parse(payload); } catch { return null; }
    };

    const handleIncomingMessage = async (senderId, payload) => {
        const data = parsePlain(payload);

        if (data) {
            // --- Handshake: trust-on-first-use public key exchange ---
            if (data.type === 'handshake') {
                if (data.publicKey && data.publicKey.kty === 'RSA') {
                    const known = getPeerKeys(user.username)[senderId];
                    if (!known) {
                        savePeerKey(user.username, senderId, {
                            publicKey: data.publicKey,
                            displayName: String(data.displayName || '').slice(0, 60),
                        });
                        log(`Stored public key for ${senderId} (first use)`);
                    } else if (known.publicKey.n !== data.publicKey.n) {
                        warn(`⚠ Public key for ${senderId} CHANGED. Ignoring new key.`);
                    }
                }
                return;
            }

            // --- Files ---
            if (data.type === 'file-start') {
                const size = Number(data.fileSize);
                const total = Number(data.totalChunks);
                if (!data.fileId || !(size >= 0) || size > MAX_FILE_SIZE || !(total >= 0) || total > Math.ceil(MAX_FILE_SIZE / FILE_CHUNK_SIZE) + 1) {
                    warn(`Rejected file-start from ${senderId}`);
                    return;
                }
                transfersRef.current[data.fileId] = {
                    from: senderId,
                    chunks: new Array(total),
                    receivedCount: 0,
                    metadata: {
                        fileId: data.fileId,
                        fileName: String(data.fileName || 'file').slice(0, 200),
                        fileSize: size,
                        fileType: String(data.fileType || 'application/octet-stream').slice(0, 100),
                        totalChunks: total,
                        timestamp: nowTime(),
                    },
                };
                return;
            }

            if (data.type === 'file-chunk') {
                const t = transfersRef.current[data.fileId];
                if (t && t.from === senderId && Number.isInteger(data.chunkIndex)
                    && data.chunkIndex >= 0 && data.chunkIndex < t.metadata.totalChunks
                    && t.chunks[data.chunkIndex] === undefined && typeof data.data === 'string') {
                    t.chunks[data.chunkIndex] = data.data;
                    t.receivedCount++;
                }
                return;
            }

            if (data.type === 'file-end') {
                const t = transfersRef.current[data.fileId];
                if (!t || t.from !== senderId) return;
                delete transfersRef.current[data.fileId];

                if (t.receivedCount !== t.metadata.totalChunks) {
                    error(`File ${t.metadata.fileName} incomplete (${t.receivedCount}/${t.metadata.totalChunks}), discarded`);
                    return;
                }
                const blob = new Blob(t.chunks.map(b64 => new Uint8Array(base64ToBuffer(b64))), { type: t.metadata.fileType });
                const m = t.metadata;
                setChats(prev => ({
                    ...prev,
                    [senderId]: [...(prev[senderId] || []), {
                        id: m.fileId, sender: senderId, text: m.fileName, isFile: true,
                        fileUrl: URL.createObjectURL(blob), fileType: m.fileType, fileSize: m.fileSize,
                        time: m.timestamp, ts: Date.now(),
                    }],
                }));
                setContacts(prev => (prev.find(c => c.id === senderId) ? prev : [...prev, { id: senderId, name: getPeerKeys(user.username)[senderId]?.displayName || senderId, lastMessage: '', lastMessageTime: '' }]));
                updateContactLastMessage(senderId, `📎 ${m.fileName}`, m.timestamp, m.fileId);
                return;
            }

            // --- Group invite (must come from a member and include us) ---
            if (data.type === 'group-invite') {
                const valid = typeof data.groupId === 'string' && data.groupId.startsWith('group-')
                    && Array.isArray(data.members)
                    && data.members.includes(senderId) && data.members.includes(user.peerId);
                if (!valid) {
                    warn(`Rejected invalid group invite from ${senderId}`);
                    return;
                }
                setContacts(prev => {
                    if (prev.find(c => c.id === data.groupId)) return prev;
                    return [...prev, {
                        id: data.groupId,
                        name: String(data.name || 'Group').slice(0, 60),
                        isGroup: true,
                        members: data.members.map(String),
                        lastMessage: 'You were added',
                        lastMessageTime: nowTime(),
                    }];
                });
                return;
            }
            return; // unknown plaintext type
        }

        // --- Encrypted packets ---
        let parsed;
        try {
            const bytes = CryptoJS.AES.decrypt(payload, SECRET_KEY);
            const original = bytes.toString(CryptoJS.enc.Utf8);
            if (!original) return;
            parsed = JSON.parse(original);
        } catch (err) {
            error("Decryption/parse failed:", err);
            return;
        }

        // Delete: a peer may only delete messages THEY sent
        if (parsed.type === 'delete') {
            let chatId = senderId;
            if (parsed.groupId) {
                const g = contactsRef.current.find(c => c.id === parsed.groupId && c.isGroup);
                if (!g || !g.members.includes(senderId)) return;
                chatId = parsed.groupId;
            }
            setChats(prev => ({
                ...prev,
                [chatId]: (prev[chatId] || []).map(msg =>
                    (msg.id === parsed.targetId && msg.sender === senderId)
                        ? { ...msg, deleted: true, text: '' }
                        : msg),
            }));
            setContacts(prev => prev.map(c => (c.id === chatId && c.lastMessageId === parsed.targetId
                ? { ...c, lastMessage: '🚫 This message was deleted' } : c)));
            return;
        }

        // Group message
        if (parsed.type === 'group-msg') {
            const { groupId, id, text, time, signature, senderId: claimedSender } = parsed;
            const group = contactsRef.current.find(c => c.id === groupId && c.isGroup);
            if (!group || claimedSender !== senderId || !group.members.includes(senderId)) {
                warn(`Rejected group message from ${senderId}`);
                return;
            }
            const isVerified = await verifyFrom(senderId, id, text, time, signature);
            const senderName = contactsRef.current.find(c => c.id === senderId)?.name
                || getPeerKeys(user.username)[senderId]?.displayName
                || senderId.substring(0, 6);

            setChats(prev => {
                const history = prev[groupId] || [];
                if (history.find(m => m.id === id)) return prev;
                return { ...prev, [groupId]: [...history, { id, sender: senderId, senderName, text, time, ts: Date.now(), isVerified }] };
            });
            updateContactLastMessage(groupId, `${senderName}: ${text}`, time, id);
            return;
        }

        // Direct message
        if (parsed.type === 'msg') {
            const { id, text, time, signature } = parsed;
            const isVerified = await verifyFrom(senderId, id, text, time, signature);

            setChats(prev => {
                const history = prev[senderId] || [];
                if (history.find(m => m.id === id)) return prev;
                return { ...prev, [senderId]: [...history, { id, sender: senderId, text, time, ts: Date.now(), isVerified }] };
            });

            setContacts(prev => {
                if (prev.find(c => c.id === senderId)) {
                    return prev.map(c => (c.id === senderId ? { ...c, lastMessage: text, lastMessageTime: time, lastMessageId: id } : c));
                }
                return [...prev, {
                    id: senderId,
                    name: getPeerKeys(user.username)[senderId]?.displayName || senderId.substring(0, 6),
                    lastMessage: text, lastMessageTime: time, lastMessageId: id,
                }];
            });
        }
    };

    useEffect(() => { handlerRef.current = handleIncomingMessage; });

    // ---------- outgoing ----------
    const encrypt = (obj) => CryptoJS.AES.encrypt(JSON.stringify(obj), SECRET_KEY).toString();

    const handleSendMessage = async (text) => {
        const chatId = activeContactId;
        if (!chatId || !text || !text.trim()) return;

        const time = nowTime();
        const id = crypto.randomUUID();
        let signature = null;
        if (privateKeyRef.current) {
            try { signature = await signMessage(privateKeyRef.current, id + text + time); }
            catch (e) { error("Signing failed", e); }
        }

        setChats(prev => ({
            ...prev,
            [chatId]: [...(prev[chatId] || []), { id, sender: 'me', text, time, ts: Date.now(), isVerified: true, status: 'sending' }],
        }));
        updateContactLastMessage(chatId, text, time, id);

        const contact = contactsRef.current.find(c => c.id === chatId);

        if (contact?.isGroup) {
            const packet = encrypt({ type: 'group-msg', groupId: chatId, id, text, time, signature, senderId: user.peerId });
            const results = await Promise.all(contact.members.filter(m => m !== user.peerId).map(async (memberId) => {
                const conn = await whenOpen(memberId);
                if (!conn) return false;
                try { conn.send(packet); return true; } catch { return false; }
            }));
            setMsgStatus(chatId, id, results.some(Boolean) ? 'sent' : 'failed');
        } else {
            const conn = await whenOpen(chatId);
            let ok = false;
            if (conn) {
                try { conn.send(encrypt({ type: 'msg', id, text, time, signature })); ok = true; }
                catch (e) { error('Send failed', e); }
            }
            setMsgStatus(chatId, id, ok ? 'sent' : 'failed');
        }
    };

    const handleRetry = () => {
        const id = activeIdRef.current;
        if (!id) return;
        const c = contactsRef.current.find(x => x.id === id);
        const targets = c?.isGroup ? c.members.filter(m => m !== user.peerId) : [id];
        targets.forEach(t => {
            if (connectionsRef.current[t]?.open) return;
            // Drop any stuck attempt so a fresh one starts immediately
            const stuck = connectionsRef.current[t];
            if (stuck) { dropConnection(stuck, 'disconnected'); try { stuck.close(); } catch { /* ignore */ } }
            whenOpen(t).then(conn => { if (!conn) setStatus(t, 'disconnected'); });
        });
    };

    const handleSendFile = async (file) => {
        const chatId = activeContactId;
        if (!chatId || !file) return;
        if (contactsRef.current.find(c => c.id === chatId)?.isGroup) {
            alert("File sharing in groups is not supported yet.");
            return;
        }
        if (file.size > MAX_FILE_SIZE) {
            alert(`File too large. Maximum is ${Math.round(MAX_FILE_SIZE / 1024 / 1024)} MB.`);
            return;
        }

        const fileId = crypto.randomUUID();
        const totalChunks = Math.ceil(file.size / FILE_CHUNK_SIZE);
        const time = nowTime();

        setChats(prev => ({
            ...prev,
            [chatId]: [...(prev[chatId] || []), {
                id: fileId, sender: 'me', text: file.name, isFile: true,
                fileUrl: URL.createObjectURL(file), fileType: file.type, fileSize: file.size,
                time, ts: Date.now(), isVerified: true, status: 'sending',
            }],
        }));
        updateContactLastMessage(chatId, `📎 ${file.name}`, time, fileId);

        try {
            const conn = await whenOpen(chatId);
            if (!conn) throw new Error('peer not reachable');

            conn.send(JSON.stringify({
                type: 'file-start', fileId, fileName: file.name, fileSize: file.size,
                fileType: file.type, totalChunks, timestamp: time,
            }));

            for (let i = 0; i < totalChunks; i++) {
                // Backpressure: don't flood the data channel
                while (conn.open && conn.dataChannel && conn.dataChannel.bufferedAmount > BUFFER_HIGH_WATER) {
                    await sleep(25);
                }
                if (!conn.open) throw new Error('connection closed mid-transfer');
                const buf = await file.slice(i * FILE_CHUNK_SIZE, (i + 1) * FILE_CHUNK_SIZE).arrayBuffer();
                conn.send(JSON.stringify({ type: 'file-chunk', fileId, chunkIndex: i, data: bufferToBase64(buf) }));
            }
            conn.send(JSON.stringify({ type: 'file-end', fileId }));
            setMsgStatus(chatId, fileId, 'sent');
        } catch (e) {
            error('File send failed:', e);
            setMsgStatus(chatId, fileId, 'failed');
        }
    };

    const handleCreateGroup = (groupName, memberIds) => {
        const groupId = `group-${crypto.randomUUID()}`;
        const members = [...memberIds, user.peerId];

        setContacts(prev => [...prev, {
            id: groupId, name: groupName, isGroup: true, members,
            lastMessage: 'Group Created', lastMessageTime: nowTime(),
        }]);

        const invite = JSON.stringify({ type: 'group-invite', groupId, name: groupName, members });
        memberIds.forEach(async (memberId) => {
            const conn = await whenOpen(memberId);
            if (conn) conn.send(invite);
            else warn(`Could not deliver group invite to ${memberId} (offline). Offline delivery arrives with the backend.`);
        });
    };

    const handleDeleteMessage = (msgId, forEveryone) => {
        const chatId = activeContactId;
        if (!chatId) return;

        setChats(prev => ({
            ...prev,
            [chatId]: (prev[chatId] || []).map(msg => (msg.id === msgId ? { ...msg, deleted: true, text: '' } : msg)),
        }));

        if (!forEveryone) return;
        const contact = contactsRef.current.find(c => c.id === chatId);
        const packet = encrypt({ type: 'delete', targetId: msgId, groupId: contact?.isGroup ? chatId : undefined });
        const targets = contact?.isGroup ? contact.members.filter(m => m !== user.peerId) : [chatId];
        targets.forEach(t => {
            const conn = connectionsRef.current[t];
            if (conn?.open) { try { conn.send(packet); } catch (e) { error('Delete send failed', e); } }
        });
    };

    const handleClearChat = (contactId) => {
        if (confirm("Delete this conversation and all its messages?")) {
            setChats(prev => {
                const next = { ...prev };
                delete next[contactId];
                return next;
            });
            setContacts(prev => prev.filter(c => c.id !== contactId));
            setActiveContactId(null);
        }
    };

    const handleRenameContact = (contactId, newName) => {
        if (!newName.trim()) return;
        setContacts(prev => prev.map(c => (c.id === contactId ? { ...c, name: newName.trim() } : c)));
    };

    // Contacts are resolved through the server's key directory (real user + trusted public key).
    // Returns an error message, or null on success.
    const handleAddContact = async (phoneInput, nickname) => {
        const phone = normalizePhone(phoneInput);
        if (!phone) return 'Enter a valid Pakistani mobile number (e.g. 03001234567).';
        if (phone === user.phone) return 'You cannot add yourself.';
        const peerId = `phone-${phone}`;
        if (contactsRef.current.find(c => c.id === peerId)) return 'Contact already exists.';

        let found;
        try {
            found = await lookupUser(phone);
        } catch (e) {
            if (e instanceof ApiError && e.status === 404) return 'No AetherTalk account exists for that number.';
            return e instanceof ApiError ? e.message : 'Lookup failed. Try again.';
        }

        // The directory is the source of truth for the public key (replaces trust-on-first-use)
        if (found.publicKey) {
            savePeerKey(user.username, peerId, { publicKey: found.publicKey, displayName: found.displayName, source: 'directory' });
        }
        setContacts(prev => [...prev, {
            id: peerId,
            userId: found.id,
            phone,
            name: nickname || found.displayName,
            lastMessage: '',
            lastMessageTime: '',
        }]);
        return null;
    };

    // ---------- derived view state ----------
    const activeMessages = activeContactId ? (chats[activeContactId] || []) : [];
    const activeContact = contacts.find(c => c.id === activeContactId) || (activeContactId ? { id: activeContactId } : null);

    let activeStatus = 'disconnected';
    if (activeContact?.isGroup) {
        const others = activeContact.members.filter(m => m !== user.peerId);
        if (others.some(m => connStatus[m] === 'connected')) activeStatus = 'connected';
        else if (others.some(m => connStatus[m] === 'connecting')) activeStatus = 'connecting';
    } else if (activeContactId) {
        activeStatus = connStatus[activeContactId] || 'disconnected';
    }

    return (
        <div className={`flex h-screen overflow-hidden ${theme === 'dark' ? 'dark bg-gray-900' : 'bg-gray-100'}`}>
            <div className={`${activeContactId ? 'hidden md:flex' : 'flex'} w-full md:w-80 flex-col h-full border-r ${theme === 'dark' ? 'border-gray-700' : 'border-gray-200'}`}>
                <Sidebar
                    user={user}
                    contacts={contacts}
                    activeContactId={activeContactId}
                    onSelectContact={setActiveContactId}
                    onAddContact={handleAddContact}
                    onCreateGroup={handleCreateGroup}
                    onLogout={onLogout}
                    theme={theme}
                    toggleTheme={toggleTheme}
                />
            </div>

            <div className={`${!activeContactId ? 'hidden md:flex' : 'flex'} flex-1 h-full flex-col`}>
                <ChatArea
                    activeContact={activeContact}
                    messages={activeMessages}
                    onSendMessage={handleSendMessage}
                    onSendFile={handleSendFile}
                    onDeleteMessage={handleDeleteMessage}
                    onClearChat={() => handleClearChat(activeContactId)}
                    onRenameContact={(name) => handleRenameContact(activeContactId, name)}
                    onRetry={handleRetry}
                    myId={user.peerId}
                    connectionStatus={activeStatus}
                    routeInfo={activeContactId ? routeInfo[activeContactId] : null}
                    signalingStatus={signalingStatus}
                    onBack={() => setActiveContactId(null)}
                    theme={theme}
                />
            </div>
        </div>
    );
};

export default Dashboard;
