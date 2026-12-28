import Dexie from 'dexie';

// One database per user, so accounts on the same browser never see each other's data.
export const openDb = (userId) => {
    const db = new Dexie(`aethertalk_${userId}`, { chromeTransactionDurability: 'strict' });
    db.version(1).stores({
        contacts: 'id',            // id = peerId
        messages: 'id, chatId, ts',
        outbox: 'id',              // messages not yet acknowledged by the server
        kv: 'key',
    });
    db.version(2).stores({
        outbox: 'id, clientTs',
        readReceipts: 'id',
        deletedMessages: '[chatId+id]',
    });
    return db;
};

// One-time import of the old localStorage store (pre-IndexedDB versions)
export const importLegacyData = async (db, username) => {
    if (await db.kv.get('legacyImported')) return;
    try {
        const saved = JSON.parse(localStorage.getItem(`chat_data_${username}`) || 'null');
        if (saved) {
            if (saved.contacts?.length) await db.contacts.bulkPut(saved.contacts);
            const rows = Object.entries(saved.chats || {}).flatMap(([chatId, msgs]) =>
                msgs.map((m, i) => ({
                    ...m, chatId, ts: m.ts ?? i, fileUrl: null,
                    status: m.status === 'sending' ? 'failed' : m.status,
                })));
            if (rows.length) await db.messages.bulkPut(rows);
        }
    } catch (e) {
        console.error('Legacy import failed', e);
    }
    await db.kv.put({ key: 'legacyImported', value: true });
};

export const loadAll = async (db) => {
    const [contacts, messages] = await Promise.all([db.contacts.toArray(), db.messages.orderBy('ts').toArray()]);
    const chats = {};
    messages.forEach(m => { (chats[m.chatId] ||= []).push(m); });
    return { contacts, chats };
};
