import { getDb } from './mongo';
import type { UserDoc } from './users';

/**
 * Who is signed in to Attenly, kept for the backend sync: it only syncs people who are.
 * `signedInUntil` on the user is when their newest Google sign-in ends. Signing out sets it
 * to null; a device still signed in puts it back the next time the app is opened there.
 * None of these touch `updatedAt`, which guards the linked accounts (lib/db/users.ts).
 */
const users = async () => (await getDb()).collection<UserDoc>('users');

/** How long a sign-in lasts: NextAuth's default, which lib/auth.ts keeps. */
const SIGN_IN_MS = 30 * 86_400_000;

/** Remembers a sign-in that ends at `until`; an earlier end than the one saved changes nothing. */
export async function markSignedIn(googleId: string, until: Date): Promise<void> {
  await (await users()).updateOne({ googleId }, { $max: { signedInUntil: until } });
}

export async function markSignedOut(googleId: string): Promise<void> {
  await (await users()).updateOne({ googleId }, { $set: { signedInUntil: null } });
}

/**
 * Users from before this was kept count as signed in for one sign-in's length from now: any
 * session they still have ends within it.
 */
export async function assumeSignedIn(now = new Date()): Promise<void> {
  await (await users()).updateMany({ signedInUntil: { $exists: false } }, { $set: { signedInUntil: new Date(now.getTime() + SIGN_IN_MS) } });
}

export function isSignedIn(user: Pick<UserDoc, 'signedInUntil'>, now = Date.now()): boolean {
  return user.signedInUntil != null && new Date(user.signedInUntil).getTime() > now;
}
