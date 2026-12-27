import { getGoogleUser, isGoogleConfigured } from '@/lib/auth';
import { getUser, liftOldBuildPauses, prefsOf, viewAccounts } from '@/lib/db/users';
import { markSignedIn } from '@/lib/db/sign-ins';
import { getLatestSnapshot, toClientSnapshot } from '@/lib/db/snapshots';
import { FRESH_MS } from '@/lib/sync';
import { ownerTag, OWNER_COOKIE } from '@/lib/owner';

export const dynamic = 'force-dynamic';

/**
 * GET /api/data?account=<universityId>
 * Instant load for the app: who is signed in, their linked ERP accounts (no
 * passwords) and the latest cloud-synced snapshot of the chosen account. No
 * ERP round-trip happens here; the client asks /api/erp/hard-sync when the
 * snapshot is older than FRESH_MS.
 */
/**
 * A readable cookie naming (by a hash) the Google user this browser is signed in as. The
 * app paints its cached copy before this route answers only when the cache belongs to the
 * same user, so someone signing in after another person never sees that person's data.
 */
function ownerCookie(req: Request, tag: string | null): string {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return tag
    ? `${OWNER_COOKIE}=${tag}; Path=/; Max-Age=${30 * 86_400}; SameSite=Lax${secure}`
    : `${OWNER_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

export async function GET(req: Request) {
  const me = await getGoogleUser();
  if (!me) {
    return Response.json({ signedIn: false, googleConfigured: isGoogleConfigured() }, { headers: { 'Set-Cookie': ownerCookie(req, null) } });
  }
  const owner = ownerTag(me.googleId);
  const requested = new URL(req.url).searchParams.get('account');
  try {
    // The app always asks for the account it showed last, so fetch that snapshot alongside
    // the user instead of after it: one database round trip instead of two.
    const [found, guess] = await Promise.all([
      getUser(me.googleId),
      requested ? getLatestSnapshot(me.googleId, requested) : Promise.resolve(null),
    ]);
    // An account the previous build paused only because it couldn't read the new encryption.
    const user = found && (await liftOldBuildPauses(found).catch(() => false)) ? await getUser(me.googleId) : found;
    // Once per sign-in: the backend sync only syncs people who are signed in.
    if (user && me.signedInUntil && !(user.signedInUntil && new Date(user.signedInUntil) >= me.signedInUntil)) {
      await markSignedIn(me.googleId, me.signedInUntil).catch(() => undefined);
    }
    const accounts = user ? viewAccounts(user) : [];
    const active = accounts.find((a) => a.universityId === requested) ?? accounts[0] ?? null;
    // Snapshots are keyed by the Google user, so a guess for an account that is no longer linked
    // is simply discarded.
    const snap = !active ? null : active.universityId === requested ? guess : await getLatestSnapshot(me.googleId, active.universityId);
    return Response.json({
      signedIn: true,
      user: { name: me.name, email: me.email, image: me.image },
      accounts,
      active: active?.universityId ?? null,
      snapshot: snap ? toClientSnapshot(snap) : null,
      ...prefsOf(user),
      freshMs: FRESH_MS,
      serverNow: Date.now(),
      owner,
    }, { headers: { 'Set-Cookie': ownerCookie(req, owner) } });
  } catch (e) {
    console.error('[api/data]', e instanceof Error ? e.message : e);
    return Response.json(
      { signedIn: true, error: 'Attenly can’t reach its database right now.', code: 'db_unavailable' },
      { status: 503 },
    );
  }
}
