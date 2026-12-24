import { useEffect, useRef, useState } from 'react';
import { importLegacyData, loadAll, openDb } from './db';

// Holds contacts + chats in React state and writes every change through to IndexedDB.
export function useChatStorage(user) {
    const [db] = useState(() => openDb(user.id));
    const [contacts, setContacts] = useState([]);
    const [chats, setChats] = useState({});
    const [ready, setReady] = useState(false);

    const savedMessages = useRef(new Map()); // id -> last persisted object (reference equality = unchanged)
    const savedContactIds = useRef(new Set());

    useEffect(() => {
        let cancelled = false;
        (async () => {
            await importLegacyData(db, user.username);
            const data = await loadAll(db);
            if (cancelled) return;
            // Blob URLs do not survive a reload
            const loadedChats = Object.fromEntries(Object.entries(data.chats).map(([k, msgs]) => [
                k, msgs.map(m => ({ ...m, fileUrl: null })),
            ]));
            Object.values(loadedChats).flat().forEach(m => savedMessages.current.set(m.id, m));
            savedContactIds.current = new Set(data.contacts.map(c => c.id));
            setContacts(data.contacts);
            setChats(loadedChats);
            setReady(true);
        })();
        return () => { cancelled = true; };
    }, [db, user.username]);

    useEffect(() => {
        if (!ready) return;
        const current = new Set(contacts.map(c => c.id));
        const removed = [...savedContactIds.current].filter(id => !current.has(id));
        savedContactIds.current = current;
        db.transaction('rw', db.contacts, async () => {
            if (removed.length) await db.contacts.bulkDelete(removed);
            await db.contacts.bulkPut(contacts);
        }).catch(e => console.error('Persisting contacts failed', e));
    }, [contacts, ready, db]);

    useEffect(() => {
        if (!ready) return;
        const changed = [];
        Object.entries(chats).forEach(([chatId, msgs]) => msgs.forEach(m => {
            if (!m.durableDirect && savedMessages.current.get(m.id) !== m) {
                savedMessages.current.set(m.id, m);
                changed.push({ ...m, chatId, fileUrl: null });
            }
        }));
        if (changed.length) db.messages.bulkPut(changed).catch(e => console.error('Persisting messages failed', e));
    }, [chats, ready, db]);

    const deleteChat = async (chatId) => {
        (chats[chatId] || []).forEach(m => savedMessages.current.delete(m.id));
        await db.transaction('rw', db.messages, db.deletedMessages, async () => {
            const history = db.messages.where('chatId').equals(chatId);
            if (!chatId.startsWith('group-')) {
                const ids = await history.primaryKeys();
                await db.deletedMessages.bulkPut(ids.map(id => ({ chatId, id, hidden: true })));
            }
            await history.delete();
        });
    };

    return { db, ready, contacts, setContacts, chats, setChats, deleteChat };
}
