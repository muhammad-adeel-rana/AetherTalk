// WebSocket client for the AetherTalk server relay (store-and-forward + receipts).
// Auto-reconnects with exponential backoff; refreshes the access token when the server rejects it.
export class RelaySocket {
    constructor({ url, getToken, refreshToken, onStatus, onReady, onFrame }) {
        Object.assign(this, { url, getToken, refreshToken, onStatus, onReady, onFrame });
        this.ws = null;
        this.stopped = true;
        this.authed = false;
        this.attempts = 0;
        this.timers = { retry: null, ping: null };
    }

    start() {
        this.stopped = false;
        this.#open();
    }

    stop() {
        this.stopped = true;
        clearTimeout(this.timers.retry);
        clearInterval(this.timers.ping);
        this.authed = false;
        if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; }
    }

    get ready() { return this.authed; }

    /** Returns false if the socket is not ready (callers keep the message in the outbox). */
    send(frame) {
        if (!this.authed || this.ws?.readyState !== WebSocket.OPEN) return false;
        try {
            this.ws.send(JSON.stringify(frame));
            return true;
        } catch {
            return false;
        }
    }

    #open() {
        if (this.stopped) return;
        const token = this.getToken();
        if (!token) { this.onStatus?.('offline'); return; }
        this.onStatus?.('connecting');

        const ws = new WebSocket(this.url);
        this.ws = ws;
        let lastFrameAt = Date.now();

        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token, reliable: true }));

        ws.onmessage = (ev) => {
            if (this.ws !== ws) return;
            let frame;
            try { frame = JSON.parse(ev.data); } catch { return; }
            lastFrameAt = Date.now();
            // The server only talks to authenticated sockets. Queued messages arrive BEFORE 'ready',
            // and we must be able to confirm them immediately, so any non-error frame means we are authed.
            if (frame.type !== 'error') this.authed = true;
            if (frame.type === 'ready') {
                this.attempts = 0;
                this.onStatus?.('online');
                clearInterval(this.timers.ping);
                this.timers.ping = setInterval(() => {
                    if (Date.now() - lastFrameAt > 45_000) ws.close();
                    else this.send({ type: 'ping' });
                }, 15_000);
                this.onReady?.(frame);
            }
            this.onFrame?.(frame);
        };

        ws.onclose = async (ev) => {
            this.authed = false;
            clearInterval(this.timers.ping);
            if (this.stopped) return;
            this.onStatus?.('offline');
            if (ev.code === 4401) {
                // Token expired/invalid: try to get a fresh one before reconnecting
                try { await this.refreshToken(); } catch { /* session cleared by the API layer */ }
            }
            this.#scheduleReconnect();
        };

        ws.onerror = () => { /* onclose follows */ };
    }

    #scheduleReconnect() {
        if (this.stopped) return;
        const delay = Math.min(1000 * 2 ** this.attempts, 30_000) + Math.random() * 500;
        this.attempts++;
        clearTimeout(this.timers.retry);
        this.timers.retry = setTimeout(() => this.#open(), delay);
    }
}
