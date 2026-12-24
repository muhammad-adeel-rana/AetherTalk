import { error, warn } from '../../utils/logger';
import { encodeMessage, isMessageId } from './chatPackets';
import { nowTime } from './chatState';

export function createGroupActions({
    ownPeerId, findContact, setContacts, setChats, sendToPeer, whenOpen,
    verify, getPeerName, updateContactLastMessage, setMsgStatus,
}) {
    const findGroup = groupId => {
        const contact = findContact(groupId);
        return contact?.isGroup ? contact : null;
    };

    const createGroup = (name, memberIds) => {
        const groupId = `group-${crypto.randomUUID()}`;
        const members = [...memberIds, ownPeerId];
        setContacts(prev => [...prev, {
            id: groupId, name, isGroup: true, members,
            lastMessage: 'Group Created', lastMessageTime: nowTime(),
        }]);

        const invite = JSON.stringify({ type: 'group-invite', groupId, name, members });
        for (const memberId of memberIds) {
            void whenOpen(memberId).then(connection => {
                if (connection) connection.send(invite);
                else warn(`Could not deliver group invite to ${memberId} (offline)`);
            }).catch(cause => error('Group invite failed', cause));
        }
    };

    const receiveInvite = (senderId, { groupId, name, members }) => {
        const valid = typeof groupId === 'string' && groupId.startsWith('group-')
            && Array.isArray(members) && members.includes(senderId) && members.includes(ownPeerId);
        if (!valid) {
            warn(`Rejected invalid group invite from ${senderId}`);
            return;
        }
        const inviteTime = nowTime();
        setContacts(prev => {
            if (prev.some(contact => contact.id === groupId)) return prev;
            return [...prev, {
                id: groupId, name: String(name || 'Group').slice(0, 60), isGroup: true,
                members: members.map(String), lastMessage: 'You were added', lastMessageTime: inviteTime,
            }];
        });
    };

    const send = (contact, record, signature) => {
        const { id, chatId, text, time } = record;
        setChats(prev => ({ ...prev, [chatId]: [...(prev[chatId] || []), record] }));
        updateContactLastMessage(chatId, text, time, id);

        const packet = encodeMessage({ type: 'group-msg', groupId: chatId, id, text, time, signature, senderId: ownPeerId });
        const sends = contact.members.filter(memberId => memberId !== ownPeerId).map(async memberId => {
            try {
                const connection = await whenOpen(memberId);
                if (!connection) return false;
                connection.send(packet);
                return true;
            } catch {
                return false;
            }
        });
        void Promise.all(sends).then(results => setMsgStatus(chatId, id, results.some(Boolean) ? 'sent' : 'failed'));
    };

    const receive = async (senderId, packet) => {
        const { groupId, id, text, time } = packet;
        const group = findGroup(groupId);
        if (!group || packet.senderId !== senderId || !group.members.includes(senderId)) {
            warn(`Rejected group message from ${senderId}`);
            return;
        }
        const isVerified = await verify(senderId, packet);
        const senderName = findContact(senderId)?.name
            || getPeerName(senderId) || senderId.substring(0, 6);
        const ts = Date.now();

        setChats(prev => {
            const history = prev[groupId] || [];
            if (history.some(message => message.id === id)) return prev;
            return {
                ...prev,
                [groupId]: [...history, { id, sender: senderId, senderName, text, time, ts, isVerified }],
            };
        });
        updateContactLastMessage(groupId, `${senderName}: ${text}`, time, id);
    };

    const receiveDeletion = (senderId, { groupId, targetId }) => {
        const group = findGroup(groupId);
        if (!isMessageId(targetId) || !group?.members.includes(senderId)) return;
        setChats(prev => ({
            ...prev,
            [groupId]: (prev[groupId] || []).map(message => message.id === targetId && message.sender === senderId
                ? { ...message, deleted: true, text: '' } : message),
        }));
        setContacts(prev => prev.map(contact => contact.id === groupId && contact.lastMessageId === targetId
            ? { ...contact, lastMessage: '🚫 This message was deleted' } : contact));
    };

    const remove = (contact, message, forEveryone) => {
        const { id: groupId, members } = contact;
        setChats(prev => ({
            ...prev,
            [groupId]: (prev[groupId] || []).map(item => item.id === message.id
                ? { ...item, deleted: true, text: '' } : item),
        }));
        if (!forEveryone) return;
        const packet = encodeMessage({ type: 'delete', targetId: message.id, groupId });
        members.filter(id => id !== ownPeerId).forEach(id => sendToPeer(id, packet));
    };

    return { createGroup, receiveInvite, send, receive, receiveDeletion, remove };
}
