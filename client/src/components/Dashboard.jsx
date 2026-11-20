import { useState, useEffect, useRef } from 'react';
import Peer from 'peerjs';
import CryptoJS from 'crypto-js';
import Sidebar from './Sidebar';
import ChatArea from './ChatArea';
import { importKey, signMessage, verifyMessage, bufferToBase64, base64ToBuffer } from '../utils/crypto';
import { PEER_SERVER, ICE_SERVERS, IS_DEV, MAX_FILE_SIZE, WS_URL } from '../utils/config';
import { getRouteInfo } from '../utils/connectionStats';
import { log, warn, error } from '../utils/logger';
import { lookupUser, getUserById } from '../api/auth';
import { ApiError, refreshAccessToken } from '../api/client';
import { getSession } from '../api/session';
import { normalizePhone } from '../utils/phone';
import { useChatStorage } from '../store/useChatStorage';
import { RelaySocket } from '../realtime/relay';

// TODO(Phase 2): a hardcoded shared key is NOT real end-to-end encryption.
// It is kept only until per-conversation keys (ECDH + AES-GCM) replace it.
const SECRET_KEY = "my-super-secret-demo-key";

const CONNECT_TIMEOUT = 15000; // ms to wait for a data channel to open
const POLL_INTERVAL = 10000;
const FILE_CHUNK_SIZE = 16 * 1024;
const BUFFER_HIGH_WATER = 1024 * 1024; // pause sending when >1MB queued in the data channel

// Delivery progress only ever moves forward
const STATUS_RANK = { failed: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const nowTime = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Trust store of other peers' public keys (directory-provided, or learned via handshake)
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
    const { db, ready, contacts, setContacts, chats, setChats, deleteChat } = useChatStorage(user);
    const [activeContactId, setActiveContactId] = useState(null);

    // P2P connection state is tracked PER contact
    const [connStatus, setConnStatus] = useState({});   // peerId -> connected|connecting|disconnected|error
    const [routeInfo, setRouteInfo] = useState({});     // peerId -> { route: 'direct'|'relay', ... }
    const [relayStatus, setRelayStatus] = useState('connecting'); // server relay: connecting|online|offline

    const peerRef = useRef(null);
    const relayRef = useRef(null);
    const connectionsRef = useRef({});          // peerId -> DataConnection
    const privateKeyRef = useRef(null);
    const activeIdRef = useRef(null);
    const contactsRef = useRef(contacts);
    const handlerRef = useRef(null);            // latest P2P/relay packet handler
    const relayFrameRef = useRef(null);         // latest relay frame handler
    const transfersRef = useRef({});            // incoming file transfers
    const userIdCache = useRef(new Map());      // server userId -> peerId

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

    // ---------- message state helpers ----------
    // Move a message's delivery status forward (never backwards)
    const bumpStatus = (msgId, status) =>
        setChats(prev => {
            for (const [chatId, msgs] of Object.entries(prev)) {
                const i = msgs.findIndex(m => m.id === msgId);
                if (i === -1) continue;
                const cur = msgs[i];
                const allowed = status === 'failed' ? cur.status === 'sending' : (STATUS_RANK[status] > (STATUS_RANK[cur.status] ?? 0));
                if (!allowed) return prev;
                const next = msgs.slice();
                next[i] = { ...cur, status };
                return { ...prev, [chatId]: next };
            }
            return prev;
        });

    const setMsgStatus = (chatId, msgId, status) =>
        setChats(prev => ({
            ...prev,
            [chatId]: (prev[chatId] || []).map(m => (m.id === msgId ? { ...m, status } : m)),
        }));

    const updateContactLastMessage = (contactId, text, time, msgId) =>
        setContacts(prev => prev.map(c => (c.id === contactId
            ? { ...c, lastMessage: text, lastMessageTime: time, lastMessageId: msgId }
            : c)));

    // ---------- identity resolution (server userId <-> peerId) ----------
    const saveDirectoryKey = (peerId, found) => {
        if (found.publicKey) savePeerKey(user.username, peerId, { publicKey: found.publicKey, displayName: found.displayName, source: 'directory' });
    };

    // A contact's server user id (needed to address relay messages). Legacy contacts are resolved lazily.
    const resolveUserId = async (contact) => {
        if (contact.userId) return contact.userId;
        const phone = contact.id.replace(/^phone-/, '');
        const found = await lookupUser(phone);
        saveDirectoryKey(contact.id, found);
        setContacts(prev => prev.map(c => (c.id === contact.id ? { ...c, userId: found.id, phone } : c)));
        return found.id;
    };

    const peerIdForUser = async (userId) => {
        const cached = userIdCache.current.get(userId);
        if (cached) return cached;
        const known = contactsRef.current.find(c => c.userId === userId);
        if (known) { userIdCache.current.set(userId, known.id); return known.id; }

        const found = await getUserById(userId);
        const peerId = `phone-${found.phone}`;
        saveDirectoryKey(peerId, found);
        setContacts(prev => {
            const existing = prev.find(c => c.id === peerId);
            if (existing) return prev.map(c => (c.id === peerId ? { ...c, userId: found.id, phone: found.phone } : c));
            return [...prev, { id: peerId, userId: found.id, phone: found.phone, name: found.displayName, lastMessage: '', lastMessageTime: '' }];
        });
        userIdCache.current.set(userId, peerId);
        return peerId;
    };

    // ---------- P2P connection management ----------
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
            if (connectionsRef.current[peerId] !== conn) return;
            log(`Connection to ${peerId} open`);
            setStatus(peerId, 'connected');
            try { sendHandshake(conn); } catch (e) { error('Handshake failed', e); }
            refreshRoute(conn);
        };

        conn.on('open', onOpen);
        if (conn.open) onOpen();

        conn.on('data', (payload) => handlerRef.current?.(peerId, payload, 'p2p'));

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

    const ensureConnection = (peerId) => {
        const peer = peerRef.current;
        if (!peer || !peer.open || peer.destroyed) return null;

        const existing = connectionsRef.current[peerId];
        if (existing) {
            if (existing.open) return existing;
            if (Date.now() - existing._startedAt < CONNECT_TIMEOUT) return existing;
            warn(`Connection to ${peerId} timed out, retrying`);
            const stale = existing;
            dropConnection(stale, 'disconnected');
            try { stale.close(); } catch { /* ignore */ }
        }

        const conn = peer.connect(peerId, { reliable: true });
        setupConnection(conn);
        return conn;
    };

    const whenOpen = async (peerId, timeout = CONNECT_TIMEOUT) => {
        const deadline = Date.now() + timeout;
        if (!ensureConnection(peerId)) return null;
        while (Date.now() < deadline) {
            const c = connectionsRef.current[peerId];
            if (c?.open) return c;
            if (!c) return null;
            await sleep(150);
        }
        return null;
    };

    // Opportunistic P2P to the active chat (and its members for groups)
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
                        conn.close();
                        return;
                    }
                    // Glare: the side with the smaller ID keeps its outgoing connection.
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
                setTimeout(() => {
                    if (!cancelled && !thisPeer.destroyed) {
                        try { thisPeer.reconnect(); } catch { scheduleRetry('reconnect failed'); }
                    }
                }, 2000);
            });

            thisPeer.on('error', (err) => {
                error("PeerJS error:", err.type, err.message);
                if (err.type === 'peer-unavailable') {
                    const m = /peer (\S+)/.exec(err.message || '');
                    const target = m && m[1];
                    const c = target && connectionsRef.current[target];
                    if (c && !c.open) {
                        dropConnection(c, 'disconnected');
                        try { c.close(); } catch { /* ignore */ }
                    }
                } else if (err.type === 'unavailable-id') {
                    scheduleRetry(`ID ${user.peerId} is taken`, 6);
                } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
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

    // ---------- server relay (store-and-forward, acks, receipts) ----------
    const flushOutbox = async () => {
        const items = (await db.outbox.toArray()).sort((a, b) => a.clientTs - b.clientTs);
        items.forEach(o => relayRef.current?.send({
            type: 'send', id: o.id, to: o.to, ciphertext: o.ciphertext, clientTs: o.clientTs,
        }));
    };

    const handleRelayFrame = async (frame) => {
        switch (frame.type) {
            case 'ack':
                await db.outbox.delete(frame.id);
                bumpStatus(frame.id, 'sent');
                break;
            case 'receipt':
                bumpStatus(frame.id, frame.status);
                break;
            case 'error':
                warn('Relay error', frame);
                if (frame.id) {
                    await db.outbox.delete(frame.id);
                    bumpStatus(frame.id, 'failed');
                }
                break;
            case 'message': {
                let peerId;
                try { peerId = await peerIdForUser(frame.from); }
                catch (e) { error('Could not resolve sender, will retry on reconnect', e); return; }
                await handleIncomingMessage(peerId, frame.ciphertext, 'relay');
                // Always confirm (even duplicates / undecryptable) so the server can purge it
                relayRef.current?.send({ type: 'delivered', id: frame.id });
                break;
            }
            default:
        }
    };

    useEffect(() => { relayFrameRef.current = handleRelayFrame; });

    useEffect(() => {
        if (!ready) return;
        const relay = new RelaySocket({
            url: WS_URL,
            getToken: () => getSession()?.accessToken,
            refreshToken: refreshAccessToken,
            onStatus: setRelayStatus,
            onReady: () => { flushOutbox().catch(e => error('Outbox flush failed', e)); },
            onFrame: (f) => relayFrameRef.current?.(f),
        });
        relayRef.current = relay;
        relay.start();
        return () => { relay.stop(); relayRef.current = null; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, user.id]);

    // Read receipts: tell the server which messages of the open chat have been seen
    useEffect(() => {
        if (!activeContactId || relayStatus !== 'online') return;
        const contact = contacts.find(c => c.id === activeContactId);
        if (!contact || contact.isGroup) return;
        const unread = (chats[activeContactId] || []).filter(m => m.sender !== 'me' && m.viaRelay && !m.readSent && !m.deleted && !m.isFile);
        if (!unread.length) return;
        if (relayRef.current?.send({ type: 'read', ids: unread.slice(0, 100).map(m => m.id) })) {
            const ids = new Set(unread.slice(0, 100).map(m => m.id));
            setChats(prev => ({
                ...prev,
                [activeContactId]: (prev[activeContactId] || []).map(m => (ids.has(m.id) ? { ...m, readSent: true } : m)),
            }));
        }
    }, [activeContactId, chats, contacts, relayStatus, setChats]);

    // ---------- verification ----------
    const verifyFrom = async (peerId, id, text, time, signature) => {
        if (!signature) return false;
        const keyJwk = getPeerKeys(user.username)[peerId]?.publicKey;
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

    // ---------- incoming (P2P data channel or server relay) ----------
    const parsePlain = (payload) => {
        if (typeof payload !== 'string' || !payload.startsWith('{')) return null;
        try { return JSON.parse(payload); } catch { return null; }
    };

    const handleIncomingMessage = async (senderId, payload, via = 'p2p') => {
        const data = via === 'p2p' ? parsePlain(payload) : null; // plaintext control packets only travel P2P

        if (data) {
            // --- Handshake: learn a key only if the directory has not already given us one ---
            if (data.type === 'handshake') {
                if (data.publicKey && data.publicKey.kty === 'RSA') {
                    const known = getPeerKeys(user.username)[senderId];
                    if (!known) {
                        savePeerKey(user.username, senderId, {
                            publicKey: data.publicKey,
                            displayName: String(data.displayName || '').slice(0, 60),
                            source: 'handshake',
                        });
                        log(`Stored public key for ${senderId} (first use)`);
                    } else if (known.publicKey.n !== data.publicKey.n) {
                        warn(`⚠ Public key for ${senderId} differs from the one we trust. Ignoring.`);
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
            return;
        }

        // --- Encrypted packets (both transports) ---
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

        // Group message (P2P mesh only for now)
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

        // Direct message. May arrive twice (P2P fast path + relay): dedupe by id.
        if (parsed.type === 'msg') {
            const { id, text, time, signature } = parsed;
            const isVerified = await verifyFrom(senderId, id, text, time, signature);
            const viaRelay = via === 'relay';

            setChats(prev => {
                const history = prev[senderId] || [];
                const existing = history.find(m => m.id === id);
                if (existing) {
                    // Second copy: remember that the server has it too (needed for read receipts)
                    if (viaRelay && !existing.viaRelay) {
                        return { ...prev, [senderId]: history.map(m => (m.id === id ? { ...m, viaRelay: true } : m)) };
                    }
                    return prev;
                }
                return { ...prev, [senderId]: [...history, { id, sender: senderId, text, time, ts: Date.now(), isVerified, viaRelay }] };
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

    // Queue a packet for a direct chat: durable outbox + relay (guaranteed) + P2P fast path (if open)
    const dispatchDirect = async (contact, packet, id) => {
        const to = await resolveUserId(contact);
        const clientTs = Date.now();
        await db.outbox.put({ id, to, ciphertext: packet, clientTs });
        relayRef.current?.send({ type: 'send', id, to, ciphertext: packet, clientTs }); // else flushed on (re)connect

        const conn = connectionsRef.current[contact.id];
        if (conn?.open) { try { conn.send(packet); } catch (e) { warn('P2P fast path failed', e); } }
    };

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
            // Groups still use the P2P mesh (server-side groups come later)
            const packet = encrypt({ type: 'group-msg', groupId: chatId, id, text, time, signature, senderId: user.peerId });
            const results = await Promise.all(contact.members.filter(m => m !== user.peerId).map(async (memberId) => {
                const conn = await whenOpen(memberId);
                if (!conn) return false;
                try { conn.send(packet); return true; } catch { return false; }
            }));
            setMsgStatus(chatId, id, results.some(Boolean) ? 'sent' : 'failed');
            return;
        }

        try {
            await dispatchDirect(contact || { id: chatId }, encrypt({ type: 'msg', id, text, time, signature }), id);
        } catch (e) {
            error('Could not queue message', e);
            setMsgStatus(chatId, id, 'failed');
        }
    };

    const handleRetry = () => {
        const id = activeIdRef.current;
        if (!id) return;
        const c = contactsRef.current.find(x => x.id === id);
        const targets = c?.isGroup ? c.members.filter(m => m !== user.peerId) : [id];
        targets.forEach(t => {
            if (connectionsRef.current[t]?.open) return;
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
            // Files are direct peer-to-peer only (the server relay carries small messages)
            const conn = await whenOpen(chatId);
            if (!conn) throw new Error('peer not reachable directly');

            conn.send(JSON.stringify({
                type: 'file-start', fileId, fileName: file.name, fileSize: file.size,
                fileType: file.type, totalChunks, timestamp: time,
            }));

            for (let i = 0; i < totalChunks; i++) {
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
            else warn(`Could not deliver group invite to ${memberId} (offline). Server-side groups will fix this.`);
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
        const deletePacket = { type: 'delete', targetId: msgId, groupId: contact?.isGroup ? chatId : undefined };

        if (contact?.isGroup) {
            const packet = encrypt(deletePacket);
            contact.members.filter(m => m !== user.peerId).forEach(t => {
                const conn = connectionsRef.current[t];
                if (conn?.open) { try { conn.send(packet); } catch (e) { error('Delete send failed', e); } }
            });
        } else {
            // Relay it so an offline recipient also gets the deletion
            dispatchDirect(contact || { id: chatId }, encrypt(deletePacket), crypto.randomUUID())
                .catch(e => error('Delete send failed', e));
        }
    };

    const handleClearChat = (contactId) => {
        if (confirm("Delete this conversation and all its messages?")) {
            deleteChat(contactId);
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

    // Contacts are resolved through the server's key directory. Returns an error message, or null on success.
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

        saveDirectoryKey(peerId, found);
        setContacts(prev => [...prev, {
            id: peerId, userId: found.id, phone,
            name: nickname || found.displayName,
            lastMessage: '', lastMessageTime: '',
        }]);
        return null;
    };

    // ---------- derived view state ----------
    if (!ready) {
        return <div className="min-h-screen flex items-center justify-center text-gray-500">Loading your chats…</div>;
    }

    const activeMessages = activeContactId ? (chats[activeContactId] || []) : [];
    const activeContact = contacts.find(c => c.id === activeContactId) || (activeContactId ? { id: activeContactId } : null);

    const unreadCounts = Object.fromEntries(Object.entries(chats).map(([id, msgs]) => [
        id, id === activeContactId ? 0 : msgs.filter(m => m.sender !== 'me' && !m.readSent && !m.deleted).length,
    ]));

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
                    unreadCounts={unreadCounts}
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
                    serverStatus={relayStatus}
                    onBack={() => setActiveContactId(null)}
                    theme={theme}
                />
            </div>
        </div>
    );
};

export default Dashboard;
