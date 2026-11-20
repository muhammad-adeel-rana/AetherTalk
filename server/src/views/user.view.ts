import type { UserRow } from '../models/types';

export const toPublicUser = (u: UserRow) => ({
  id: u.id,
  phone: u.phone,
  displayName: u.display_name,
  publicKey: u.public_key,
});

export interface Session { accessToken: string; refreshToken: string; user: UserRow }

export const toSessionView = (s: Session) => ({
  accessToken: s.accessToken,
  refreshToken: s.refreshToken,
  user: toPublicUser(s.user),
});
