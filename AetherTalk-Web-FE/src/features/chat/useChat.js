import { useEffect, useRef, useState } from 'react';
import { usePeerConnections } from '../../realtime/usePeerConnections';
import { useRelayDelivery } from '../../realtime/useRelayDelivery';
import { useChatStorage } from '../../store/useChatStorage';
import { error } from '../../utils/logger';
import { decodeChatPacket } from './chatPackets';
import { createOutgoingRecord, getConversationStatus, mergeStoredMessage } from './chatState';
import { createDirectMessageActions, useReadReceipts } from './directMessages';
import { createGroupActions } from './groupChats';
import { useChatContacts } from './useChatContacts';
import { useFileTransfers } from './useFileTransfers';
import { useMessageIdentity } from './useMessageIdentity';

export function useChat(user) {
    const { db, ready, contacts, setContacts, chats, setChats, deleteChat } = useChatStorage(user);
    const [activeContactId, setActiveContactId] = useState(null);
    const listenersRef = useRef(null);
    const directory = useChatContacts({ user, contacts, setContacts });
    const identity = useMessageIdentity(user.username);
    const peer = usePeerConnections({ user, activeContactId, findContact: directory.findContact, listenersRef });

    const showStoredMessage = record => setChats(prev => mergeStoredMessage(prev, record));
    const setMsgStatus = (chatId, id, status) => setChats(prev => ({
        ...prev,
        [chatId]: (prev[chatId] || []).map(message => message.id === id ? { ...message, status } : message),
    }));
    const updateContactLastMessage = (contactId, text, time, id) => setContacts(prev => prev.map(contact =>
        contact.id === contactId ? { ...contact, lastMessage: text, lastMessageTime: time, lastMessageId: id } : contact));

    const direct = createDirectMessageActions({
        db, verify: identity.verify, getPeerName: identity.getPeerName,
        sendToPeer: peer.sendToPeer, showStoredMessage, setContacts, updateContactLastMessage,
    });
    const groups = createGroupActions({
        ownPeerId: user.peerId, findContact: directory.findContact, setContacts, setChats,
        sendToPeer: peer.sendToPeer, whenOpen: peer.whenOpen,
        verify: identity.verify, getPeerName: identity.getPeerName, updateContactLastMessage, setMsgStatus,
    });
    const files = useFileTransfers({
        setChats, setContacts, getPeerName: identity.getPeerName,
        whenOpen: peer.whenOpen, setMsgStatus, updateContactLastMessage,
    });

    const handlePacket = async (senderId, payload, via, frame) => {
        const decoded = decodeChatPacket(payload, via);
        if (!decoded) return false;
        const { channel, packet } = decoded;
        if (channel === 'control') {
            switch (packet.type) {
                case 'handshake': return identity.learnPeerKey(senderId, packet);
                case 'group-invite': return groups.receiveInvite(senderId, packet);
                case 'file-start':
                case 'file-chunk':
                case 'file-end': return files.receiveFilePacket(senderId, packet);
                default: return false;
            }
        }

        switch (packet.type) {
            case 'msg': return direct.receive(senderId, packet, frame);
            case 'group-msg': return groups.receive(senderId, packet);
            case 'delete': return packet.groupId
                ? groups.receiveDeletion(senderId, packet)
                : direct.receiveDeletion(senderId, packet.targetId);
            default: return false;
        }
    };

    useEffect(() => {
        listenersRef.current = {
            onPacket: (peerId, payload) => handlePacket(peerId, payload, 'p2p'),
            onDisconnect: files.forgetTransfersFrom,
        };
    });

    const relayStatus = useRelayDelivery({
        db, ready, onUpdated: showStoredMessage,
        deliver: async frame => handlePacket(await directory.peerIdForUser(frame.from), frame.ciphertext, 'relay', frame),
        resolveRecipient: directory.resolveRecipient,
    });
    useReadReceipts({ activeContactId, chats, db, setChats });

    const activeContact = activeContactId
        ? contacts.find(contact => contact.id === activeContactId) || { id: activeContactId }
        : null;
    const activeMessages = chats[activeContactId] || [];

    const sendMessage = async text => {
        if (!activeContact || !text?.trim()) return;
        const record = createOutgoingRecord(activeContact.id, text);
        const signature = await identity.sign(record);
        const actions = activeContact.isGroup ? groups : direct;
        await actions.send(activeContact, { ...record, isVerified: Boolean(signature) }, signature);
    };

    const deleteMessage = (id, forEveryone) => {
        const message = activeMessages.find(item => item.id === id);
        if (!activeContact || !message) return;
        const actions = activeContact.isGroup ? groups : direct;
        return actions.remove(activeContact, message, forEveryone);
    };

    const clearChat = async () => {
        if (!activeContactId || !confirm('Delete this conversation and all its messages?')) return;
        try { await deleteChat(activeContactId); }
        catch (cause) {
            error('Could not clear the conversation', cause);
            alert('Could not clear the conversation. Please try again.');
            return;
        }
        setChats(prev => {
            const next = { ...prev };
            delete next[activeContactId];
            return next;
        });
        setContacts(prev => prev.filter(contact => contact.id !== activeContactId));
        setActiveContactId(null);
    };

    const unreadCounts = Object.fromEntries(Object.entries(chats).map(([id, messages]) => [
        id, id === activeContactId ? 0 : messages.filter(message => message.sender !== 'me' && !message.readSent && !message.deleted).length,
    ]));

    return {
        ready, contacts, unreadCounts, activeContact, activeMessages, relayStatus,
        activeStatus: getConversationStatus(activeContact, user.peerId, peer.connStatus),
        routeInfo: activeContactId ? peer.routeInfo[activeContactId] : null,
        selectContact: setActiveContactId,
        addContact: directory.handleAddContact,
        renameContact: name => directory.handleRenameContact(activeContactId, name),
        createGroup: groups.createGroup,
        sendMessage,
        sendFile: file => files.sendFile(activeContact, file),
        deleteMessage,
        clearChat,
        retryPeer: peer.retryActive,
    };
}
