import { z } from 'zod';

const uuid = z.string().uuid();

export const clientFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), token: z.string() }),
  z.object({
    type: z.literal('send'), id: uuid, to: uuid,
    ciphertext: z.string().min(1).max(100_000),
    signature: z.string().max(2_000).optional(),
    clientTs: z.number().int().optional(),
  }),
  z.object({ type: z.literal('delivered'), id: uuid }),
  z.object({ type: z.literal('read'), ids: z.array(uuid).min(1).max(100) }),
  z.object({ type: z.literal('ping') }),
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;
