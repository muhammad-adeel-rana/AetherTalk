const STATUS_RANK = { sending: 0, failed: 1, sent: 2, delivered: 3, read: 4 };

export const nowTime = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function createOutgoingRecord(chatId, text) {
    return {
        id: crypto.randomUUID(), chatId, sender: 'me',
        text, time: nowTime(), ts: Date.now(), status: 'sending',
    };
}

export const mergeStoredMessage = (chats, record) => {
    const history = chats[record.chatId] || [];
    const current = history.find(message => message.id === record.id);
    const message = { ...record };
    if (current?.deleted) Object.assign(message, { deleted: true, text: '' });
    if (current?.readSent) message.readSent = true;
    if ((STATUS_RANK[current?.status] ?? -1) > (STATUS_RANK[message.status] ?? -1)) {
        message.status = current.status;
    }
    const updated = current
        ? history.map(item => item.id === message.id ? message : item)
        : [...history, message];
    return { ...chats, [record.chatId]: updated.sort((a, b) => a.ts - b.ts) };
};

export function getConversationStatus(contact, ownPeerId, statuses) {
    if (!contact?.isGroup) return statuses[contact?.id] || 'disconnected';
    const peers = contact.members.filter(id => id !== ownPeerId);
    if (peers.some(id => statuses[id] === 'connected')) return 'connected';
    if (peers.some(id => statuses[id] === 'connecting')) return 'connecting';
    return 'disconnected';
}
