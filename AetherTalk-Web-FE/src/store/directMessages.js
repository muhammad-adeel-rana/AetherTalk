const STATUS_ORDER = { failed: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

export function queueOutgoing(db, entry, message) {
    if (!message) return db.outbox.add(entry);
    return db.transaction('rw', db.messages, db.outbox, async () => {
        await db.messages.add(message);
        await db.outbox.add(entry);
    });
}

// Keep the outbox entry until the server confirms the message or rejects it permanently.
export function settleOutgoing(db, id, status) {
    return db.transaction('rw', db.messages, db.outbox, async () => {
        const current = await db.messages.get(id);
        let updated;
        if (current?.sender === 'me' && !current.isFile) {
            const advances = status === 'failed'
                ? current.status === 'sending'
                : STATUS_ORDER[status] > (STATUS_ORDER[current.status] ?? 0);
            if (advances) {
                updated = { ...current, status, durableDirect: true };
                await db.messages.put(updated);
            }
        }
        await db.outbox.delete(id);
        return updated;
    });
}

export function saveIncoming(db, message, contact) {
    return db.transaction('rw', db.messages, db.contacts, db.deletedMessages, async () => {
        const current = await db.messages.get(message.id);
        if (current && (current.sender !== message.sender || current.chatId !== message.chatId || current.isFile)) {
            return null;
        }
        const deletion = await db.deletedMessages.get([message.chatId, message.id]);
        if (deletion?.hidden) return { hidden: true };
        const record = current ? {
            ...current,
            ...(!current.viaRelay && message.viaRelay ? {
                text: message.text, time: message.time, ts: message.ts, isVerified: message.isVerified, viaRelay: true,
            } : {}),
            durableDirect: true,
        } : message;
        if (deletion || current?.deleted) {
            record.deleted = true;
            record.text = '';
        }
        await db.messages.put(record);
        const savedContact = await db.contacts.get(message.chatId);
        const updatedContact = {
            ...contact, ...savedContact,
            userId: contact.userId ?? savedContact?.userId,
        };
        if (!updatedContact.lastMessageTs || record.ts >= updatedContact.lastMessageTs) {
            Object.assign(updatedContact, {
                lastMessage: record.deleted ? 'This message was deleted' : record.text,
                lastMessageTime: record.time, lastMessageId: record.id, lastMessageTs: record.ts,
            });
        }
        await db.contacts.put(updatedContact);
        return { record, contact: updatedContact };
    });
}

export function deleteDirectMessage(db, chatId, id, sender, outgoing) {
    return db.transaction('rw', db.messages, db.contacts, db.deletedMessages, db.outbox, async () => {
        const current = await db.messages.get(id);
        if (current && (current.chatId !== chatId || current.sender !== sender)) return;
        const key = [chatId, id];
        if (!(await db.deletedMessages.get(key))) await db.deletedMessages.put({ chatId, id });
        if (outgoing) await db.outbox.add(outgoing);
        if (!current) return;
        const record = { ...current, deleted: true, text: '', durableDirect: true };
        await db.messages.put(record);
        const contact = await db.contacts.get(chatId);
        if (contact?.lastMessageId === id) await db.contacts.update(chatId, { lastMessage: 'This message was deleted' });
        return record;
    });
}

export function queueReadReceipts(db, ids) {
    return db.transaction('rw', db.messages, db.readReceipts, async () => {
        const records = (await db.messages.bulkGet(ids))
            .filter(record => record?.viaRelay && !record.readSent && !record.deleted)
            .map(record => ({ ...record, readSent: true, durableDirect: true }));
        await db.readReceipts.bulkPut(records.map(({ id }) => ({ id })));
        await db.messages.bulkPut(records);
        return records;
    });
}
