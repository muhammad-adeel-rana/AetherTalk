import { useEffect, useState } from 'react';
import { deleteDirectMessage, queueOutgoing, queueReadReceipts, saveIncoming } from '../../store/directMessages';
import { error } from '../../utils/logger';
import { encodeMessage, isMessageId } from './chatPackets';

const MAX_TEXT_BYTES = 40_000;

export function createDirectMessageActions({
    db, verify, getPeerName, sendToPeer, showStoredMessage, setContacts, updateContactLastMessage,
}) {
    const send = async (contact, record, signature) => {
        const { id, text, time } = record;
        if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
            throw new Error('This message is too long. Split it into smaller messages and try again.');
        }
        const message = { ...record, durableDirect: true };
        const entry = {
            id, chatId: contact.id, to: contact.userId, clientTs: Date.now(),
            ciphertext: encodeMessage({ type: 'msg', id, text, time, signature }),
        };
        try {
            await queueOutgoing(db, entry, message);
        } catch (cause) {
            error('Could not queue message', cause);
            throw new Error('Could not save this message. Your draft is still here.');
        }

        sendToPeer(contact.id, entry.ciphertext);
        showStoredMessage(message);
        updateContactLastMessage(contact.id, text, time, id);
    };

    const receive = async (senderId, parsed, frame) => {
        const { id, text, time, signature } = parsed;
        if (!isMessageId(id) || typeof text !== 'string' || !text.trim() || typeof time !== 'string') return false;
        if (frame && id !== frame.id) return false;
        const stored = await saveIncoming(db, {
            id, chatId: senderId, sender: senderId, text, time,
            ts: (frame && Date.parse(frame.serverTs)) || Date.now(),
            isVerified: await verify(senderId, { id, text, time, signature }),
            viaRelay: Boolean(frame), durableDirect: true,
        }, {
            id: senderId, userId: frame?.from,
            name: getPeerName(senderId) || senderId.substring(0, 6),
        });
        if (!stored) return false;
        if (stored.hidden) return true;
        showStoredMessage(stored.record);
        setContacts(prev => {
            const existing = prev.find(c => c.id === senderId);
            const next = {
                ...stored.contact, ...existing,
                userId: frame?.from ?? existing?.userId ?? stored.contact.userId,
            };
            if (stored.record.ts >= (existing?.lastMessageTs ?? 0)) {
                Object.assign(next, {
                    lastMessage: stored.record.deleted ? 'This message was deleted' : stored.record.text,
                    lastMessageTime: stored.record.time,
                    lastMessageId: id,
                    lastMessageTs: stored.record.ts,
                });
            }
            return existing ? prev.map(c => c.id === senderId ? next : c) : [...prev, next];
        });
        return true;
    };

    const receiveDeletion = async (senderId, targetId) => {
        if (!isMessageId(targetId)) return false;
        const record = await deleteDirectMessage(db, senderId, targetId, senderId);
        if (record) showStoredMessage(record);
        setContacts(prev => prev.map(contact => contact.id === senderId && contact.lastMessageId === targetId
            ? { ...contact, lastMessage: 'This message was deleted' } : contact));
        return true;
    };

    const remove = async (contact, current, forEveryone) => {
        const chatId = contact.id;
        const msgId = current.id;
        const outgoing = forEveryone && current.sender === 'me' ? {
            id: crypto.randomUUID(), chatId, to: contact.userId, clientTs: Date.now(),
            ciphertext: encodeMessage({ type: 'delete', targetId: msgId }),
        } : undefined;
        try {
            const record = await deleteDirectMessage(db, chatId, msgId, current.sender, outgoing);
            if (record) showStoredMessage(record);
            setContacts(prev => prev.map(c => c.id === chatId && c.lastMessageId === msgId
                ? { ...c, lastMessage: 'This message was deleted' } : c));
            if (outgoing) sendToPeer(chatId, outgoing.ciphertext);
        } catch (e) {
            error('Could not save message deletion', e);
            alert('Could not delete the message. Please try again.');
        }
    };

    return { send, receive, receiveDeletion, remove };
}

export function useReadReceipts({ activeContactId, chats, db, setChats }) {
    const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');

    useEffect(() => {
        const update = () => setPageVisible(document.visibilityState === 'visible');
        document.addEventListener('visibilitychange', update);
        return () => document.removeEventListener('visibilitychange', update);
    }, []);

    useEffect(() => {
        if (!activeContactId || !pageVisible || activeContactId.startsWith('group-')) return;
        const ids = (chats[activeContactId] || [])
            .filter(m => m.sender !== 'me' && m.viaRelay && !m.readSent && !m.deleted && !m.isFile)
            .slice(0, 100).map(m => m.id);
        if (!ids.length) return;
        queueReadReceipts(db, ids)
            .then(records => {
                if (!records.length) return;
                const committed = new Set(records.map(record => record.id));
                setChats(prev => ({
                    ...prev,
                    [activeContactId]: (prev[activeContactId] || [])
                        .map(message => committed.has(message.id)
                            ? { ...message, readSent: true, durableDirect: true } : message),
                }));
            })
            .catch(e => error('Could not save read receipts', e));
    }, [activeContactId, chats, db, pageVisible, setChats]);
}
