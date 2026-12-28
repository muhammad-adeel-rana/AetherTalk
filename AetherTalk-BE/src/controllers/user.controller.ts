import type { RequestHandler } from 'express';
import type { UserService } from '../services/user.service.js';
import { lookupSchema, updateKeySchema, userIdParamSchema } from '../validators/auth.validator.js';
import { toPublicUser } from '../views/user.view.js';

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

  const byId: RequestHandler = async (req, res) => {
    const { id } = userIdParamSchema.parse(req.params);
    res.json(toPublicUser(await users.getById(id)));
  };

  return { me, updateKey, lookup, byId };
}
