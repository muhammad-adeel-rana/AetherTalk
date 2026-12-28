import type { MessageModel, NewMessage, QueuedMessage } from '../models/message.model.js';

export type SendResult =
  | { kind: 'stored'; message: QueuedMessage }
  | { kind: 'duplicate'; serverTs: Date }
  | { kind: 'error'; code: 'cannot_message_self' | 'unknown_recipient' | 'id_conflict' };

export interface Receipt { id: string; status: 'delivered' | 'read'; at: Date }

export function createMessageService(messages: MessageModel) {
  return {
    async send(m: NewMessage): Promise<SendResult> {
      if (m.recipientId === m.senderId) return { kind: 'error', code: 'cannot_message_self' };
      try {
        const stored = await messages.insert(m);
        if (stored) return { kind: 'stored', message: stored };
      } catch (e) {
        if ((e as { code?: string }).code === '23503') return { kind: 'error', code: 'unknown_recipient' };
        throw e;
      }
      // Same id already exists: fine if it is our own retry, a conflict if someone else owns the id
      const existing = await messages.findOwnership(m.id);
      if (!existing || existing.sender_id !== m.senderId || existing.recipient_id !== m.recipientId) {
        return { kind: 'error', code: 'id_conflict' };
      }
      return { kind: 'duplicate', serverTs: existing.server_ts };
    },

    async confirmDelivered(recipientId: string, ids: string[]) {
      const rows = await messages.markDelivered(ids, recipientId);
      return rows.map(r => ({ senderId: r.sender_id, receipt: { id: r.id, status: 'delivered', at: r.delivered_at } as Receipt }));
    },

    async confirmRead(recipientId: string, ids: string[]) {
      const rows = await messages.markRead(ids, recipientId);
      return rows.map(r => ({ senderId: r.sender_id, receipt: { id: r.id, status: 'read', at: r.read_at } as Receipt }));
    },

    pendingFor(userId: string) {
      return messages.pendingFor(userId);
    },

    pendingPage(userId: string, limit: number, after?: string) {
      return messages.pendingPage(userId, limit, after);
    },

    async missedReceiptsFor(senderId: string, limit?: number): Promise<Receipt[]> {
      const rows = await messages.unsyncedReceiptsFor(senderId, limit);
      return rows.map(m => ({ id: m.id, status: m.read_at ? 'read' : 'delivered', at: (m.read_at ?? m.delivered_at) }));
    },

    async confirmReceipts(senderId: string, delivered: string[], read: string[]) {
      if (read.length) await messages.markSenderSeen(senderId, read, 2);
      if (delivered.length) await messages.markSenderSeen(senderId, delivered, 1);
    },
  };
}
export type MessageService = ReturnType<typeof createMessageService>;
