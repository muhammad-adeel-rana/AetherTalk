import { z } from 'zod';

const uuid = z.string().uuid();
const ids = z.array(uuid).max(100);

export const clientFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), token: z.string(), reliable: z.boolean().optional() }),
  z.object({
    type: z.literal('send'), id: uuid, to: uuid,
    ciphertext: z.string().min(1).max(100_000),
    signature: z.string().max(2_000).optional(),
    clientTs: z.number().int().min(0).max(253402300799999).optional(),
  }),
  z.object({ type: z.literal('delivered'), id: uuid }),
  z.object({ type: z.literal('read'), ids: z.array(uuid).min(1).max(100) }),
  z.object({ type: z.literal('sync'), requestId: uuid, after: uuid.optional() }),
  z.object({ type: z.literal('delivered_batch'), ids }),
  z.object({ type: z.literal('receipt_seen'), delivered: ids, read: ids }),
  z.object({ type: z.literal('ping') }),
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;
