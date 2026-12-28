import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeChatPacket, encodeMessage } from '../src/features/chat/chatPackets.js';
import { mergeStoredMessage } from '../src/features/chat/chatState.js';

test('the relay accepts direct messages while peer connections still accept control and group packets', () => {
    const message = { type: 'msg', id: 'message-id', text: 'Hello', time: '12:30' };
    const invite = { type: 'group-invite', groupId: 'group-1', members: ['alice', 'bob'] };
    const groupMessage = { type: 'group-msg', groupId: invite.groupId, text: 'Hello group' };
    const encoded = encodeMessage(message);

    assert.deepEqual(decodeChatPacket(encoded, 'relay'), { channel: 'message', packet: message });
    assert.deepEqual(decodeChatPacket(encoded, 'p2p'), { channel: 'message', packet: message });
    assert.deepEqual(decodeChatPacket(JSON.stringify(invite), 'p2p'), { channel: 'control', packet: invite });
    assert.deepEqual(decodeChatPacket(encodeMessage(groupMessage), 'p2p'), { channel: 'message', packet: groupMessage });
    assert.equal(decodeChatPacket(JSON.stringify(invite), 'relay'), null);
    assert.equal(decodeChatPacket(encodeMessage(groupMessage), 'relay'), null);
});

test('a replay keeps one message and preserves newer receipts and deletions in the UI', () => {
    const current = { id: 'message-id', chatId: 'bob', ts: 2, status: 'read', readSent: true, deleted: true, text: '' };
    const replay = { id: current.id, chatId: current.chatId, ts: 2, status: 'sent', text: 'Deleted text' };
    const earlier = { id: 'earlier', chatId: 'bob', ts: 1 };
    const state = mergeStoredMessage({ bob: [current, earlier] }, replay);

    assert.deepEqual(state.bob, [earlier, current]);
    assert.equal(replay.text, 'Deleted text');
});
