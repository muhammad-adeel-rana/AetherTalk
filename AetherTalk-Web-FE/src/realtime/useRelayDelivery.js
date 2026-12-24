import { useEffect, useRef, useState } from 'react';
import { refreshAccessToken } from '../api/client';
import { getSession } from '../api/session';
import { WS_URL } from '../utils/config';
import { error } from '../utils/logger';
import { DirectDelivery } from './directDelivery';
import { RelaySocket } from './relay';

export function useRelayDelivery({ db, ready, deliver, resolveRecipient, onUpdated }) {
    const [status, setStatus] = useState('connecting');
    const callbacks = useRef({ deliver, resolveRecipient, onUpdated });
    useEffect(() => { callbacks.current = { deliver, resolveRecipient, onUpdated }; }, [deliver, resolveRecipient, onUpdated]);

    useEffect(() => {
        if (!ready) return;
        const delivery = new DirectDelivery({
            db,
            send: frame => relay.send(frame),
            deliver: frame => callbacks.current.deliver(frame),
            resolveRecipient: chatId => callbacks.current.resolveRecipient(chatId),
            onUpdated: record => callbacks.current.onUpdated(record),
            onError: cause => error('Direct message delivery will retry', cause),
        });
        const relay = new RelaySocket({
            url: WS_URL,
            getToken: () => getSession()?.accessToken,
            refreshToken: refreshAccessToken,
            onStatus: nextStatus => {
                setStatus(nextStatus);
                if (nextStatus !== 'online') delivery.disconnect();
            },
            onReady: frame => delivery.connect(frame.reliable === true),
            onFrame: frame => delivery.receive(frame),
        });
        delivery.start();
        relay.start();
        return () => { relay.stop(); delivery.stop(); };
    }, [db, ready]);

    return status;
}
