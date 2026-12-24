import type { QueuedMessage } from '../models/message.model.js';

// Frames pushed to WebSocket clients
export const messageFrame = (m: QueuedMessage) => ({
  type: 'message' as const,
  id: m.id,
  from: m.sender_id,
  ciphertext: m.ciphertext,
  signature: m.signature,
  clientTs: m.client_ts,
  serverTs: m.server_ts,
});

export const ackFrame = (id: string, status: 'stored' | 'duplicate', serverTs: Date) =>
  ({ type: 'ack' as const, id, status, serverTs });

export const receiptFrame = (id: string, status: 'delivered' | 'read', at: Date) =>
  ({ type: 'receipt' as const, id, status, at });

export const errorFrame = (code: string, id?: string) =>
  ({ type: 'error' as const, code, ...(id ? { id } : {}) });

export const readyFrame = (pending: number, receipts: number) =>
  ({ type: 'ready' as const, pending, receipts });
