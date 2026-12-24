import type { MessageService } from '../services/message.service.js';
import type { ClientFrame } from '../validators/realtime.validator.js';
import { ackFrame, errorFrame, messageFrame, readyFrame, receiptFrame } from '../views/message.view.js';
import { type Conn, type ConnectionRegistry, sendFrame } from './registry.js';

const PAGE_SIZE = 20;

/** Handles authenticated WebSocket frames. Pure orchestration: rules live in MessageService. */
export function createSocketController(messages: MessageService, registry: ConnectionRegistry) {
  /** Called once after a socket authenticates: replay queued messages and receipts it missed. */
  async function onAuthenticated(ws: Conn) {
    const userId = ws.userId!;
    if (ws.reliable) return sendFrame(ws, { ...readyFrame(0, 0), reliable: true });
    const pending = await messages.pendingFor(userId);
    pending.forEach(m => sendFrame(ws, messageFrame(m)));

    const receipts = await messages.missedReceiptsFor(userId);
    receipts.forEach(r => sendFrame(ws, receiptFrame(r.id, r.status, r.at)));
    if (receipts.length) {
      await messages.confirmReceipts(userId,
        receipts.filter(r => r.status === 'delivered').map(r => r.id),
        receipts.filter(r => r.status === 'read').map(r => r.id));
    }

    sendFrame(ws, readyFrame(pending.length, receipts.length));
  }

  async function onFrame(ws: Conn, frame: ClientFrame) {
    const me = ws.userId!;

    switch (frame.type) {
      case 'ping':
        return sendFrame(ws, { type: 'pong' });

      case 'auth':
        return; // already authenticated

      case 'sync': {
        if (!ws.reliable) return;
        const [pending, receipts] = await Promise.all([
          messages.pendingPage(me, PAGE_SIZE + 1, frame.after),
          messages.missedReceiptsFor(me, 50),
        ]);
        return sendFrame(ws, {
          type: 'sync_page', requestId: frame.requestId,
          messages: pending.slice(0, PAGE_SIZE).map(messageFrame), receipts,
          next: pending.length > PAGE_SIZE ? pending[PAGE_SIZE - 1]?.id : undefined,
        });
      }

      case 'send': {
        const result = await messages.send({
          id: frame.id, senderId: me, recipientId: frame.to,
          ciphertext: frame.ciphertext, signature: frame.signature, clientTs: frame.clientTs,
        });
        if (result.kind === 'error') return sendFrame(ws, errorFrame(result.code, frame.id));
        if (result.kind === 'duplicate') return sendFrame(ws, ackFrame(frame.id, 'duplicate', result.serverTs));
        sendFrame(ws, ackFrame(frame.id, 'stored', result.message.server_ts));
        registry.sendToUser(frame.to, messageFrame(result.message)); // live push if the recipient is online
        return;
      }

      case 'delivered':
      case 'delivered_batch': {
        const ids = frame.type === 'delivered' ? [frame.id] : frame.ids;
        for (const { senderId, receipt } of await messages.confirmDelivered(me, ids)) {
          registry.sendToUser(senderId, receiptFrame(receipt.id, receipt.status, receipt.at));
        }
        return;
      }

      case 'read': {
        for (const { senderId, receipt } of await messages.confirmRead(me, frame.ids)) {
          registry.sendToUser(senderId, receiptFrame(receipt.id, receipt.status, receipt.at));
        }
        if (ws.reliable) sendFrame(ws, { type: 'read_ack', ids: frame.ids });
        return;
      }

      case 'receipt_seen':
        return messages.confirmReceipts(me, frame.delivered, frame.read);
    }
  }

  return { onAuthenticated, onFrame };
}
