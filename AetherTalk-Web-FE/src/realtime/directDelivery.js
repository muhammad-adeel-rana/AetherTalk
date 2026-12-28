import { settleOutgoing } from '../store/directMessages.js';

const TICK_MS = 350;
const SYNC_INTERVAL_MS = 8_000;
const RESPONSE_TIMEOUT_MS = 12_000;
const MAX_RETRY_MS = 30_000;
const TERMINAL_ERRORS = new Set(['cannot_message_self', 'unknown_recipient', 'id_conflict', 'bad_frame']);

// The socket transports frames. IndexedDB owns the pending work across reloads.
export class DirectDelivery {
    constructor({ db, send, deliver, resolveRecipient, onUpdated, onError, now = Date.now }) {
        Object.assign(this, { db, send, deliver, resolveRecipient, onUpdated, onError, now });
        this.retries = new Map();
        this.frames = Promise.resolve();
        this.generation = 0;
        this.disconnect();
    }

    start() {
        this.interval = setInterval(() => {
            this.tick().catch(this.onError);
        }, TICK_MS);
    }

    stop() {
        this.disconnect();
        clearInterval(this.interval);
    }

    connect(reliable) {
        this.online = true;
        this.reliable = reliable;
    }

    disconnect() {
        this.generation++;
        this.online = false;
        this.sync = null;
        this.nextSync = 0;
        this.earliestSync = 0;
        this.nextRead = 0;
        this.after = undefined;
        this.retries.clear();
    }

    receive(frame) {
        const generation = this.generation;
        this.frames = this.frames.then(async () => {
            if (generation === this.generation) await this.#handle(frame, generation);
        }).catch(this.onError);
    }

    async tick() {
        if (!this.online || this.sending) return;
        this.sending = true;
        const generation = this.generation;
        const now = this.now();
        try {
            if (this.sync && this.sync.deadline <= now) this.sync = null;
            if (this.reliable && !this.sync && now >= this.nextSync) {
                const requestId = crypto.randomUUID();
                if (this.send({ type: 'sync', requestId, after: this.after })) {
                    this.sync = { requestId, deadline: now + RESPONSE_TIMEOUT_MS };
                    this.earliestSync = now + TICK_MS * 2;
                    this.nextSync = now + SYNC_INTERVAL_MS;
                }
                return;
            }
            if (now >= this.nextRead) {
                const ids = await this.db.readReceipts.limit(100).primaryKeys();
                if (generation !== this.generation) return;
                this.nextRead = now + (ids.length ? RESPONSE_TIMEOUT_MS : TICK_MS * 2);
                if (ids.length) {
                    if (this.send({ type: 'read', ids }) && !this.reliable) await this.db.readReceipts.bulkDelete(ids);
                    return;
                }
            }

            const entry = await this.db.outbox.orderBy('clientTs')
                .filter(item => (this.retries.get(item.id)?.at ?? 0) <= now).first();
            if (!entry || generation !== this.generation) return;
            const attempt = Math.min((this.retries.get(entry.id)?.attempt ?? 0) + 1, 4);
            this.retries.set(entry.id, { attempt, at: now + Math.min(3_000 * 2 ** (attempt - 1), MAX_RETRY_MS) });
            let to = entry.to;
            if (!to) {
                try {
                    to = await this.resolveRecipient(entry.chatId);
                    // Updating in place never resurrects a row settled by another tab.
                    await this.db.outbox.update(entry.id, { to });
                } catch (error) {
                    if (error.status === 404 && generation === this.generation) await this.#settle(entry.id, 'failed');
                    else this.onError(error);
                    return;
                }
            }
            if (generation === this.generation) {
                this.send({ type: 'send', id: entry.id, to, ciphertext: entry.ciphertext, clientTs: entry.clientTs });
            }
        } finally {
            this.sending = false;
        }
    }

    async #settle(id, status) {
        const record = await settleOutgoing(this.db, id, status);
        this.retries.delete(id);
        if (record) this.onUpdated(record);
    }

    async #handle(frame, generation) {
        switch (frame.type) {
            case 'ack':
                return this.#settle(frame.id, 'sent');
            case 'receipt':
                await this.#settle(frame.id, frame.status);
                return;
            case 'error':
                if (frame.id && TERMINAL_ERRORS.has(frame.code)) await this.#settle(frame.id, 'failed');
                return;
            case 'read_ack':
                await this.db.readReceipts.bulkDelete(frame.ids);
                if (generation === this.generation) this.nextRead = 0;
                return;
            case 'sync_needed':
                if (!this.sync) this.nextSync = Math.max(this.earliestSync, this.now());
                return;
            case 'message':
                if (await this.deliver(frame) && generation === this.generation) {
                    this.send({ type: 'delivered', id: frame.id });
                }
                return;
            case 'sync_page':
                if (this.sync?.requestId !== frame.requestId) return;
                break;
            default:
                return;
        }

        // Keep the request in flight while a page is being written.
        const request = this.sync;
        request.deadline = Infinity;
        const ids = [];
        const seen = { delivered: [], read: [] };
        try {
            for (const message of frame.messages) {
                try {
                    if (await this.deliver(message)) ids.push(message.id);
                } catch (error) {
                    this.onError(error);
                }
            }
            for (const receipt of frame.receipts) {
                try {
                    await this.#settle(receipt.id, receipt.status);
                    seen[receipt.status].push(receipt.id);
                } catch (error) {
                    this.onError(error);
                }
            }
        } finally {
            if (generation === this.generation) {
                if (ids.length) this.send({ type: 'delivered_batch', ids });
                if (seen.delivered.length || seen.read.length) this.send({ type: 'receipt_seen', ...seen });
                this.sync = null;
                this.after = frame.next;
                if (frame.next || frame.receipts.length === 50) this.nextSync = this.now() + TICK_MS * 2;
            }
        }
    }
}
