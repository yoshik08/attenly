import { getGoogleUser } from '@/lib/auth';
import { getLatestSnapshot } from '@/lib/db/snapshots';
import { summarize, type SummarySettings } from '@/lib/insights';
import { widgetCourses } from '@/lib/scriptable';
import { signWidget, verifyWidget } from '@/lib/widget-token';

export const dynamic = 'force-dynamic';

/** POST {account, settings}: a signed widget link token for the signed-in Google user. */
export async function POST(req: Request) {
  const me = await getGoogleUser();
  if (!me || !process.env.NEXTAUTH_SECRET) return Response.json({ error: 'Sign in with Google first.' }, { status: 401 });
  const { account, settings } = (await req.json()) as { account?: string; settings?: SummarySettings };
  if (!account || !settings) return Response.json({ error: 'Missing account.' }, { status: 400 });
  const { target, courseTargets, weights, tcbr } = settings;
  return Response.json({ token: signWidget({ g: me.googleId, u: account, s: { target, courseTargets, weights, tcbr } }) });
}

/** GET ?t=<token>: the latest cloud snapshot of that account, summarised for the Scriptable widget. */
export async function GET(req: Request) {
  const claims = verifyWidget(new URL(req.url).searchParams.get('t') ?? '');
  if (!claims) return Response.json({ error: 'Bad widget link.' }, { status: 401 });
  const snap = await getLatestSnapshot(claims.g, claims.u);
  if (!snap) return Response.json({ error: 'No sync yet.' }, { status: 404 });
  return Response.json(
    {
      courses: widgetCourses(snap.attendance.map((s) => summarize(s, claims.s))),
      target: claims.s.target,
      syncedAt: new Date(snap.syncedAt).getTime(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
