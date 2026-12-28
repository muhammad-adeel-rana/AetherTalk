import { HttpError } from '../errors/HttpError.js';
import type { UserModel } from '../models/user.model.js';

export function createUserService(users: UserModel) {
  return {
    async getById(id: string) {
      const user = await users.findById(id);
      if (!user) throw new HttpError(404, 'not_found');
      return user;
    },

    async updatePublicKey(id: string, publicKey: unknown) {
      await users.updatePublicKey(id, publicKey);
    },

    /** Key directory lookup by (normalized) phone number. */
    async lookupByPhone(phone: string) {
      const user = await users.findByPhone(phone);
      if (!user) throw new HttpError(404, 'user_not_found');
      return user;
    },
  };
}
export type UserService = ReturnType<typeof createUserService>;
