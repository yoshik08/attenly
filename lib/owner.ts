/**
 * Which Google user a browser's cached copy belongs to (app/api/data sets the cookie,
 * components/store.tsx reads it before painting the cache). A hash, never the id itself.
 */
import { createHash } from 'node:crypto';

export const OWNER_COOKIE = 'attenly-owner';

export function ownerTag(googleId: string): string {
  return createHash('sha256').update(`attenly-owner|${googleId}`).digest('hex').slice(0, 16);
}
