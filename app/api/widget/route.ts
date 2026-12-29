import { getGoogleUser } from '@/lib/auth';
import { getLatestSnapshot } from '@/lib/db/snapshots';
import { summarize, type SummarySettings } from '@/lib/insights';
import { widgetCourses } from '@/lib/scriptable';
import { findAccount, getUser } from '@/lib/db/users';
import { WIDGET_PAUSED } from '@/lib/paused';
import { cleanWidgetSettings, signWidget, verifyWidget } from '@/lib/widget-token';

export const dynamic = 'force-dynamic';

/** POST {account, settings}: a signed widget link token for the signed-in Google user. */
export async function POST(req: Request) {
  if (WIDGET_PAUSED) return Response.json({ error: 'The widget is temporarily unavailable.' }, { status: 503 });
  const me = await getGoogleUser();
  if (!me || !process.env.NEXTAUTH_SECRET) return Response.json({ error: 'Sign in with Google first.' }, { status: 401 });
  const { account, settings } = ((await req.json().catch(() => null)) ?? {}) as { account?: unknown; settings?: SummarySettings };
  if (typeof account !== 'string' || !account || !settings) return Response.json({ error: 'Missing account.' }, { status: 400 });
  try {
    const user = await getUser(me.googleId);
    if (!user || !findAccount(user, account)) return Response.json({ error: 'That ERP account isn’t linked to you.' }, { status: 404 });
  } catch (e) {
    console.error('[api/widget]', e instanceof Error ? e.message : e);
    return Response.json({ error: 'Attenly can’t reach its database right now.' }, { status: 503 });
  }
  return Response.json({ token: signWidget({ g: me.googleId, u: account, s: cleanWidgetSettings(settings) }) });
}

/** GET ?t=<token>: the latest cloud snapshot of that account, summarised for the Scriptable widget. */
export async function GET(req: Request) {
  // An answer without courses makes an installed widget keep its last copy. It holds nothing of
  // anyone's, so Vercel's CDN may keep it for a day (until the next deploy) and answer by itself.
  if (WIDGET_PAUSED) return Response.json({ paused: true }, { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=86400' } });
  const claims = verifyWidget(new URL(req.url).searchParams.get('t') ?? '');
  if (!claims) return Response.json({ error: 'Bad widget link.' }, { status: 401 });
  let snap;
  try {
    snap = await getLatestSnapshot(claims.g, claims.u);
  } catch (e) {
    console.error('[api/widget]', e instanceof Error ? e.message : e);
    return Response.json({ error: 'Attenly can’t reach its database right now.' }, { status: 503 });
  }
  if (!snap) return Response.json({ error: 'No sync yet.' }, { status: 404 });
  return Response.json(
    {
      courses: widgetCourses((snap.attendance ?? []).map((s) => summarize(s, claims.s)), claims.s.pctDecimals),
      target: claims.s.target,
      syncedAt: new Date(snap.syncedAt).getTime(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
