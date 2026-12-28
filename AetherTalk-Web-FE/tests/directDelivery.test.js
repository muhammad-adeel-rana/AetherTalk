import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DirectDelivery } from '../src/realtime/directDelivery.js';

function harness({ deliver = async () => true, entries = [], reliable = true } = {}) {
    let now = 100_000;
    const queued = new Map(entries.map(entry => [entry.id, entry]));
    const sent = [];
    const errors = [];
    const db = {
        readReceipts: { limit: () => ({ primaryKeys: async () => [] }) },
        messages: { get: async () => undefined },
        outbox: {
            orderBy: () => ({
                filter: predicate => ({ first: async () => [...queued.values()].find(predicate) }),
            }),
            delete: async id => queued.delete(id),
        },
        transaction: async (...args) => args.at(-1)(),
    };
    const delivery = new DirectDelivery({
        db, deliver, now: () => now,
        send: frame => { sent.push(frame); return true; },
        onError: error => errors.push(error),
    });
    delivery.connect(reliable);
    return { delivery, sent, errors, queued, advance: ms => { now += ms; } };
}

test('a failed inbox write leaves the message unconfirmed and the next page can proceed', async () => {
    let allowSave = false;
    const { delivery, sent, errors, advance } = harness({
        deliver: async frame => {
            if (frame.id === 'blocked' && !allowSave) throw new Error('DB write failed');
            return true;
        },
    });

    await delivery.tick();
    assert.equal(sent[0].type, 'sync');
    delivery.receive({
        type: 'sync_page', requestId: sent[0].requestId,
        messages: [{ id: 'blocked' }, { id: 'stored' }], receipts: [], next: 'stored',
    });
    await delivery.frames;
    assert.deepEqual(sent[1], { type: 'delivered_batch', ids: ['stored'] });
    assert.equal(errors.length, 1);

    advance(700);
    await delivery.tick();
    assert.equal(sent[2].after, 'stored');
    delivery.receive({ type: 'sync_page', requestId: sent[2].requestId, messages: [], receipts: [] });
    await delivery.frames;

    advance(8000);
    allowSave = true;
    await delivery.tick();
    assert.equal(sent[3].after, undefined);
    delivery.receive({
        type: 'sync_page', requestId: sent[3].requestId, messages: [{ id: 'blocked' }], receipts: [],
    });
    await delivery.frames;
    assert.deepEqual(sent[4], { type: 'delivered_batch', ids: ['blocked'] });
});

test('a lost acknowledgement retries the original message ID without blocking the next entry', async () => {
    const { delivery, sent, queued, advance } = harness({
        reliable: false,
        entries: [
            { id: 'first', to: 'recipient', ciphertext: 'one', clientTs: 1 },
            { id: 'second', to: 'recipient', ciphertext: 'two', clientTs: 2 },
        ],
    });

    await delivery.tick();
    advance(350);
    await delivery.tick();
    assert.deepEqual(sent.map(frame => frame.id), ['first', 'second']);
    delivery.receive({ type: 'error', code: 'rate_limited' });
    delivery.receive({ type: 'ack', id: 'second', status: 'stored' });
    await delivery.frames;
    assert.deepEqual([...queued.keys()], ['first']);

    advance(3_000);
    await delivery.tick();
    assert.deepEqual(sent[2], sent[0]);
    delivery.receive({ type: 'ack', id: 'first', status: 'duplicate' });
    await delivery.frames;
    assert.equal(queued.size, 0);
});
