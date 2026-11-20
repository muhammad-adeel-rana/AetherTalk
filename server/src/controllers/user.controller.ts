import type { RequestHandler } from 'express';
import type { UserService } from '../services/user.service';
import { lookupSchema, updateKeySchema } from '../validators/auth.validator';
import { toPublicUser } from '../views/user.view';

export function createUserController(users: UserService) {
  const me: RequestHandler = async (req, res) => {
    res.json(toPublicUser(await users.getById(req.auth!.userId)));
  };

  const updateKey: RequestHandler = async (req, res) => {
    const { publicKey } = updateKeySchema.parse(req.body);
    await users.updatePublicKey(req.auth!.userId, publicKey);
    res.json({ ok: true });
  };

  const lookup: RequestHandler = async (req, res) => {
    const { phone } = lookupSchema.parse(req.query);
    res.json(toPublicUser(await users.lookupByPhone(phone)));
  };

  return { me, updateKey, lookup };
}
