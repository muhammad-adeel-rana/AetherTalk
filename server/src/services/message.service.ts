import type { MessageModel, NewMessage, QueuedMessage } from '../models/message.model';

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
      if (!existing || existing.sender_id !== m.senderId) return { kind: 'error', code: 'id_conflict' };
      return { kind: 'duplicate', serverTs: existing.server_ts };
    },

    async confirmDelivered(recipientId: string, id: string) {
      const row = await messages.markDelivered(id, recipientId);
      return row ? { senderId: row.sender_id, receipt: { id, status: 'delivered', at: row.delivered_at } as Receipt } : null;
    },

    async confirmRead(recipientId: string, ids: string[]) {
      const rows = await messages.markRead(ids, recipientId);
      return rows.map(r => ({ senderId: r.sender_id, receipt: { id: r.id, status: 'read', at: r.read_at } as Receipt }));
    },

    /** The sender has been shown this receipt live, so don't replay it on reconnect. */
    noteSenderNotified(id: string, status: Receipt['status']) {
      return messages.markSenderSeen([id], status === 'read' ? 2 : 1);
    },

    pendingFor(userId: string) {
      return messages.pendingFor(userId);
    },

    async missedReceiptsFor(senderId: string): Promise<Receipt[]> {
      const rows = await messages.unsyncedReceiptsFor(senderId);
      return rows.map(m => ({ id: m.id, status: m.read_at ? 'read' : 'delivered', at: (m.read_at ?? m.delivered_at) }));
    },

    async markReceiptsReplayed(receipts: Receipt[]) {
      const read = receipts.filter(r => r.status === 'read').map(r => r.id);
      const delivered = receipts.filter(r => r.status === 'delivered').map(r => r.id);
      if (read.length) await messages.markSenderSeen(read, 2);
      if (delivered.length) await messages.markSenderSeen(delivered, 1);
    },
  };
}
export type MessageService = ReturnType<typeof createMessageService>;
