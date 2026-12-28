import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerUser, startEnv, WsClient, type TestEnv } from './helpers.js';

let env: TestEnv;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;

beforeAll(async () => {
  env = await startEnv();
  alice = await registerUser(env, '03001111111', 'Alice');
  bob = await registerUser(env, '03002222222', 'Bob');
});
afterAll(async () => { await env.close(); });

const msg = (to: string, extra: object = {}) => ({ type: 'send', id: randomUUID(), to, ciphertext: 'opaque-blob', signature: 'sig', clientTs: Date.now(), ...extra });

describe('realtime messaging', () => {
  it('closes unauthenticated or badly authenticated sockets', async () => {
    const c = await WsClient.connect(env);
    c.send({ type: 'auth', token: 'nope' });
    expect((await c.waitClose())?.code).toBe(4401);
    const d = await WsClient.connect(env);
    d.send(msg(bob.user.id));
    expect((await d.waitClose())?.code).toBe(4401);
  });

  it('delivers live, acks the sender, sends receipts, and purges the ciphertext', async () => {
    const a = await WsClient.connect(env, alice.accessToken);
    const b = await WsClient.connect(env, bob.accessToken);
    const m = msg(bob.user.id);
    a.send(m);

    expect((await a.next(f => f.type === 'ack' && f.id === m.id)).status).toBe('stored');
    const got = await b.next(f => f.type === 'message' && f.id === m.id);
    expect(got.from).toBe(alice.user.id);
    expect(got.ciphertext).toBe('opaque-blob');

    b.send({ type: 'delivered', id: m.id });
    expect((await a.next(f => f.type === 'receipt' && f.id === m.id)).status).toBe('delivered');

    const row = (await env.pool.query('SELECT ciphertext, signature, delivered_at FROM messages WHERE id=$1', [m.id])).rows[0];
    expect(row.ciphertext).toBeNull();
    expect(row.signature).toBeNull();
    expect(row.delivered_at).not.toBeNull();

    b.send({ type: 'read', ids: [m.id] });
    expect((await a.next(f => f.type === 'receipt' && f.status === 'read')).id).toBe(m.id);
    a.close(); b.close();
  });

  it('stores messages for an offline recipient and flushes them on connect (in order)', async () => {
    const a = await WsClient.connect(env, alice.accessToken);
    const m1 = msg(bob.user.id, { ciphertext: 'first' });
    const m2 = msg(bob.user.id, { ciphertext: 'second' });
    a.send(m1); await a.next(f => f.type === 'ack' && f.id === m1.id);
    a.send(m2); await a.next(f => f.type === 'ack' && f.id === m2.id);
    a.close();

    const b = await WsClient.connect(env); // connect manually to see the flush before 'ready'
    b.send({ type: 'auth', token: bob.accessToken });
    const ready = await b.next(f => f.type === 'ready');
    expect(ready.pending).toBeGreaterThanOrEqual(2);
    const first = await b.next(f => f.type === 'message' && f.id === m1.id);
    const second = await b.next(f => f.type === 'message' && f.id === m2.id);
    expect([first.ciphertext, second.ciphertext]).toEqual(['first', 'second']);
    b.send({ type: 'delivered', id: m1.id }); b.send({ type: 'delivered', id: m2.id });
    b.close();
  });

  it('replays missed receipts to a sender who was offline', async () => {
    const a = await WsClient.connect(env, alice.accessToken);
    const b = await WsClient.connect(env, bob.accessToken);
    const m = msg(bob.user.id);
    a.send(m); await a.next(f => f.type === 'ack');
    await b.next(f => f.type === 'message' && f.id === m.id);
    a.close();
    await new Promise(r => setTimeout(r, 100));
    b.send({ type: 'delivered', id: m.id });
    b.send({ type: 'read', ids: [m.id] });
    await new Promise(r => setTimeout(r, 200));

    const a2 = await WsClient.connect(env, alice.accessToken);
    expect((await a2.next(f => f.type === 'receipt' && f.id === m.id)).status).toBe('read');
    a2.close(); b.close();
  });

  it('is idempotent: re-sending the same id does not duplicate', async () => {
    const a = await WsClient.connect(env, alice.accessToken);
    const m = msg(bob.user.id);
    a.send(m); expect((await a.next(f => f.type === 'ack' && f.id === m.id)).status).toBe('stored');
    a.send(m); expect((await a.next(f => f.type === 'ack' && f.id === m.id)).status).toBe('duplicate');
    const n = (await env.pool.query('SELECT count(*)::int n FROM messages WHERE id=$1', [m.id])).rows[0].n;
    expect(n).toBe(1);
    a.close();
  });

  it('rejects unknown recipients, self-messages, bad frames, and message-id hijacking', async () => {
    const a = await WsClient.connect(env, alice.accessToken);
    const b = await WsClient.connect(env, bob.accessToken);
    const ghost = msg(randomUUID());
    a.send(ghost);
    expect((await a.next(f => f.type === 'error' && f.id === ghost.id)).code).toBe('unknown_recipient');

    const self = msg(alice.user.id);
    a.send(self);
    expect((await a.next(f => f.type === 'error' && f.id === self.id)).code).toBe('cannot_message_self');

    a.ws.send('not json');
    expect((await a.next(f => f.type === 'error')).code).toBe('bad_frame');

    const m = msg(bob.user.id);
    a.send(m); await a.next(f => f.type === 'ack');
    b.send({ ...m, to: alice.user.id }); // Bob reuses Alice's message id
    expect((await b.next(f => f.type === 'error')).code).toBe('id_conflict');
    a.close(); b.close();
  });

  it("does not let a third party mark someone else's message delivered/read", async () => {
    const carol = await registerUser(env, '03003333333', 'Carol');
    const a = await WsClient.connect(env, alice.accessToken);
    const c = await WsClient.connect(env, carol.accessToken);
    const m = msg(bob.user.id);
    a.send(m); await a.next(f => f.type === 'ack');
    c.send({ type: 'delivered', id: m.id });
    c.send({ type: 'read', ids: [m.id] });
    await new Promise(r => setTimeout(r, 300));
    const row = (await env.pool.query('SELECT delivered_at, read_at FROM messages WHERE id=$1', [m.id])).rows[0];
    expect(row.delivered_at).toBeNull();
    expect(row.read_at).toBeNull();
    a.close(); c.close();
  });

  it('pages offline messages with equal timestamps and retries any delivery without confirmation', async () => {
    const recipient = await registerUser(env, '03004445555', 'Dana');
    const ids = Array.from({ length: 23 }, () => randomUUID()).sort();
    await env.pool.query(
      `INSERT INTO messages (id, sender_id, recipient_id, ciphertext, server_ts)
       SELECT id, $1, $2, 'queued', '2026-01-01 12:00:00.123456Z' FROM unnest($3::uuid[]) AS id`,
      [alice.user.id, recipient.user.id, ids],
    );
    const b = await WsClient.connect(env);
    b.send({ type: 'auth', token: recipient.accessToken, reliable: true });
    expect((await b.next(f => f.type === 'ready')).reliable).toBe(true);
    const page = async (after?: string) => {
      const requestId = randomUUID();
      b.send({ type: 'sync', requestId, after });
      return b.next(f => f.type === 'sync_page' && f.requestId === requestId);
    };

    const first = await page();
    expect(first.messages.map((f: { id: string }) => f.id)).toEqual(ids.slice(0, 20));
    const second = await page(first.next);
    expect(second.messages.map((f: { id: string }) => f.id)).toEqual(ids.slice(20));
    expect(second.next).toBeUndefined();
    expect((await page()).messages[0].id).toBe(ids[0]);

    b.send({ type: 'delivered_batch', ids: ids.slice(1) });
    b.send({ type: 'read', ids: [ids[1]] });
    await b.next(f => f.type === 'read_ack');
    await expect.poll(async () => {
      const { rows } = await env.pool.query('SELECT id FROM messages WHERE recipient_id=$1 AND ciphertext IS NOT NULL', [recipient.user.id]);
      return rows.map(row => row.id);
    }).toEqual([ids[0]]);
    b.close();
  });

  it('replays a sender receipt until that sender confirms storing it', async () => {
    const sender = await registerUser(env, '03004446666', 'Evan');
    const connectReliable = async (token: string) => {
      const client = await WsClient.connect(env);
      client.send({ type: 'auth', token, reliable: true });
      await client.next(f => f.type === 'ready');
      return client;
    };
    let a = await connectReliable(sender.accessToken);
    const b = await connectReliable(bob.accessToken);
    const m = msg(bob.user.id);
    a.send(m);
    await a.next(f => f.type === 'ack' && f.id === m.id);
    b.send({ type: 'read', ids: [m.id] });
    await b.next(f => f.type === 'read_ack');

    const receipts = async (client: WsClient) => {
      const requestId = randomUUID();
      client.send({ type: 'sync', requestId });
      return (await client.next(f => f.type === 'sync_page' && f.requestId === requestId)).receipts;
    };
    expect(await receipts(a)).toMatchObject([{ id: m.id, status: 'read' }]);
    a.close();
    a = await connectReliable(sender.accessToken);
    b.send({ type: 'receipt_seen', delivered: [], read: [m.id] });
    expect(await receipts(a)).toMatchObject([{ id: m.id, status: 'read' }]);
    a.send({ type: 'receipt_seen', delivered: [], read: [m.id] });
    await expect.poll(() => receipts(a)).toEqual([]);
    a.close();
    b.close();
  });
});
