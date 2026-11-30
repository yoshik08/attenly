import { getGoogleUser, unauthorized } from '@/lib/auth';
import { findAccount, getUser } from '@/lib/db/users';
import { signCalendar } from '@/lib/calendar-token';

export const dynamic = 'force-dynamic';

/**
 * POST {account} — a signed calendar feed token for one of the signed-in Google user's
 * ERP accounts. The page turns it into the subscribe links (webcal for Apple Calendar,
 * Google Calendar's "add by URL").
 */
export async function POST(req: Request) {
  const me = await getGoogleUser();
  if (!me) return unauthorized();
  if (!process.env.NEXTAUTH_SECRET) return Response.json({ ok: false, error: 'Calendar links aren’t set up on this server.' }, { status: 503 });
  const { account } = ((await req.json().catch(() => null)) ?? {}) as { account?: unknown };
  if (typeof account !== 'string' || !account) return Response.json({ ok: false, error: 'Missing account.' }, { status: 400 });
  try {
    const user = await getUser(me.googleId);
    if (!user || !findAccount(user, account)) return Response.json({ ok: false, error: 'That ERP account isn’t linked to you.' }, { status: 404 });
    return Response.json({ ok: true, token: signCalendar({ g: me.googleId, u: account }) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[api/calendar/link]', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: 'Attenly can’t reach its database right now.' }, { status: 503 });
  }
}
