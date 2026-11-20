import type { MessageService } from '../services/message.service';
import type { ClientFrame } from '../validators/realtime.validator';
import { ackFrame, errorFrame, messageFrame, readyFrame, receiptFrame } from '../views/message.view';
import { type Conn, type ConnectionRegistry, sendFrame } from './registry';

/** Handles authenticated WebSocket frames. Pure orchestration: rules live in MessageService. */
export function createSocketController(messages: MessageService, registry: ConnectionRegistry) {
  /** Called once after a socket authenticates: replay queued messages and receipts it missed. */
  async function onAuthenticated(ws: Conn) {
    const userId = ws.userId!;
    const pending = await messages.pendingFor(userId);
    pending.forEach(m => sendFrame(ws, messageFrame(m)));

    const receipts = await messages.missedReceiptsFor(userId);
    receipts.forEach(r => sendFrame(ws, receiptFrame(r.id, r.status, r.at)));
    if (receipts.length) await messages.markReceiptsReplayed(receipts);

    sendFrame(ws, readyFrame(pending.length, receipts.length));
  }

  async function onFrame(ws: Conn, frame: ClientFrame) {
    const me = ws.userId!;

    switch (frame.type) {
      case 'ping':
        return sendFrame(ws, { type: 'pong' });

      case 'auth':
        return; // already authenticated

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

      case 'delivered': {
        const done = await messages.confirmDelivered(me, frame.id);
        if (done && registry.sendToUser(done.senderId, receiptFrame(done.receipt.id, done.receipt.status, done.receipt.at))) {
          await messages.noteSenderNotified(done.receipt.id, 'delivered');
        }
        return;
      }

      case 'read': {
        for (const { senderId, receipt } of await messages.confirmRead(me, frame.ids)) {
          if (registry.sendToUser(senderId, receiptFrame(receipt.id, receipt.status, receipt.at))) {
            await messages.noteSenderNotified(receipt.id, 'read');
          }
        }
        return;
      }
    }
  }

  return { onAuthenticated, onFrame };
}
