import { useCallback, useEffect, useRef, useState } from 'react';
import Peer from 'peerjs';
import { PEER_SERVER, ICE_SERVERS, IS_DEV } from '../utils/config';
import { getRouteInfo } from '../utils/connectionStats';
import { error, log, warn } from '../utils/logger';

const CONNECT_TIMEOUT = 15_000;
const POLL_INTERVAL = 10_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function usePeerConnections({ user, activeContactId, findContact, listenersRef }) {
    const ownPeerId = user.peerId;
    const [connStatus, setConnStatus] = useState({});
    const [routeInfo, setRouteInfo] = useState({});
    const peerRef = useRef(null);
    const connectionsRef = useRef({});
    const startedAtRef = useRef(new WeakMap());
    const identityRef = useRef(user);
    const activeIdRef = useRef(activeContactId);

    useEffect(() => { identityRef.current = user; }, [user]);
    useEffect(() => { activeIdRef.current = activeContactId; }, [activeContactId]);

    const setStatus = useCallback((peerId, status) => {
        setConnStatus(prev => prev[peerId] === status ? prev : { ...prev, [peerId]: status });
    }, []);

    const targetsFor = useCallback(chatId => {
        const contact = findContact(chatId);
        return contact?.isGroup ? contact.members.filter(id => id !== ownPeerId) : [chatId];
    }, [findContact, ownPeerId]);

    const refreshRoute = useCallback((conn) => {
        setTimeout(async () => {
            const info = await getRouteInfo(conn.peerConnection);
            if (info && connectionsRef.current[conn.peer] === conn) {
                log(`Route to ${conn.peer}:`, info);
                setRouteInfo(prev => ({ ...prev, [conn.peer]: info }));
            }
        }, 800);
    }, []);

    const sendHandshake = useCallback((conn) => {
        const user = identityRef.current;
        if (!user.publicKey) return;
        conn.send(JSON.stringify({
            type: 'handshake',
            publicKey: user.publicKey,
            username: user.username,
            displayName: user.displayName || user.username,
        }));
    }, []);

    const dropConnection = useCallback((conn, status) => {
        if (connectionsRef.current[conn.peer] === conn) {
            delete connectionsRef.current[conn.peer];
            setStatus(conn.peer, status);
            setRouteInfo(prev => {
                if (!prev[conn.peer]) return prev;
                const next = { ...prev };
                delete next[conn.peer];
                return next;
            });
            listenersRef.current?.onDisconnect(conn.peer);
        }
    }, [listenersRef, setStatus]);

    const setupConnection = useCallback((conn) => {
        const peerId = conn.peer;
        connectionsRef.current[peerId] = conn;
        startedAtRef.current.set(conn, Date.now());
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

        conn.on('data', (payload) => {
            if (connectionsRef.current[peerId] !== conn) return;
            listenersRef.current?.onPacket(peerId, payload).catch(e => error('Could not save peer message', e));
        });

        conn.on('close', () => {
            log(`Connection to ${peerId} closed`);
            dropConnection(conn, 'disconnected');
        });

        conn.on('error', (err) => {
            error("Connection error:", err);
            dropConnection(conn, 'error');
            try { conn.close(); } catch { /* already closed */ }
        });
    }, [dropConnection, listenersRef, refreshRoute, sendHandshake, setStatus]);

    const ensureConnection = useCallback((peerId) => {
        const peer = peerRef.current;
        if (!peer || !peer.open || peer.destroyed) return null;

        const existing = connectionsRef.current[peerId];
        if (existing) {
            if (existing.open) return existing;
            if (Date.now() - startedAtRef.current.get(existing) < CONNECT_TIMEOUT) return existing;
            warn(`Connection to ${peerId} timed out, retrying`);
            const stale = existing;
            dropConnection(stale, 'disconnected');
            try { stale.close(); } catch { /* ignore */ }
        }

        const conn = peer.connect(peerId, { reliable: true });
        setupConnection(conn);
        return conn;
    }, [dropConnection, setupConnection]);

    const whenOpen = useCallback(async (peerId, timeout = CONNECT_TIMEOUT) => {
        const deadline = Date.now() + timeout;
        if (!ensureConnection(peerId)) return null;
        while (Date.now() < deadline) {
            const c = connectionsRef.current[peerId];
            if (c?.open) return c;
            if (!c) return null;
            await sleep(150);
        }
        return null;
    }, [ensureConnection]);

    // Opportunistic P2P to the active chat (and its members for groups)
    useEffect(() => {
        if (!activeContactId) return;

        const connectAll = () => targetsFor(activeContactId).forEach(id => {
            const c = connectionsRef.current[id];
            if (!c || !c.open) ensureConnection(id);
        });

        connectAll();
        const interval = setInterval(connectAll, POLL_INTERVAL);
        return () => clearInterval(interval);
    }, [activeContactId, targetsFor, ensureConnection]);

    // ---------- PeerJS lifecycle ----------
    useEffect(() => {
        let cancelled = false;
        let peer = null;
        let retryTimer = null;
        let reconnectTimer = null;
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
            clearTimeout(reconnectTimer);
            if (peer && !peer.destroyed) peer.destroy();

            peer = new Peer(ownPeerId, {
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
                if (active) targetsFor(active).forEach(ensureConnection);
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
                    if (ownPeerId < conn.peer) {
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
                clearTimeout(reconnectTimer);
                reconnectTimer = setTimeout(() => {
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
                    scheduleRetry(`ID ${ownPeerId} is taken`, 6);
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
            clearTimeout(reconnectTimer);
            if (peer && !peer.destroyed) peer.destroy();
            Object.values(connections).forEach(c => { try { c.close(); } catch { /* ignore */ } });
            connectionsRef.current = {};
            peerRef.current = null;
        };
    }, [ownPeerId, dropConnection, ensureConnection, setupConnection, targetsFor]);

    const retryActive = () => {
        const id = activeIdRef.current;
        if (!id) return;
        targetsFor(id).forEach(t => {
            if (connectionsRef.current[t]?.open) return;
            const stuck = connectionsRef.current[t];
            if (stuck) { dropConnection(stuck, 'disconnected'); try { stuck.close(); } catch { /* ignore */ } }
            whenOpen(t).then(conn => { if (!conn) setStatus(t, 'disconnected'); });
        });
    };

    const sendToPeer = (peerId, payload) => {
        const connection = connectionsRef.current[peerId];
        if (!connection?.open) return;
        try { connection.send(payload); }
        catch (cause) { warn('Peer message could not be sent', cause); }
    };

    return { connStatus, routeInfo, sendToPeer, whenOpen, retryActive };
}
