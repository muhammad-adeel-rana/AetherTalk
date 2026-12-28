import { useCallback, useEffect, useRef } from 'react';
import { getUserById, lookupUser } from '../../api/auth';
import { ApiError } from '../../api/client';
import { normalizePhone } from '../../utils/phone';
import { savePeerKey } from '../../utils/keys';

export function useChatContacts({ user, contacts, setContacts }) {
    const contactsRef = useRef(contacts);
    const userIdCache = useRef(new Map());
    useEffect(() => { contactsRef.current = contacts; }, [contacts]);
    const findContact = useCallback(id => contactsRef.current.find(contact => contact.id === id), []);

    const saveDirectoryKey = (peerId, found) => {
        if (found.publicKey) savePeerKey(user.username, peerId, { publicKey: found.publicKey, displayName: found.displayName, source: 'directory' });
    };

    // A contact's server user id (needed to address relay messages). Legacy contacts are resolved lazily.
    const resolveRecipient = async (chatId) => {
        const contact = findContact(chatId);
        if (contact?.userId) return contact.userId;
        const phone = chatId.replace(/^phone-/, '');
        const found = await lookupUser(phone);
        saveDirectoryKey(chatId, found);
        setContacts(prev => prev.map(c => c.id === chatId ? { ...c, userId: found.id, phone } : c));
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
        if (findContact(peerId)) return 'Contact already exists.';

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

    return { findContact, resolveRecipient, peerIdForUser, handleAddContact, handleRenameContact };
}
