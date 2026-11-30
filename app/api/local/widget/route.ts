import { POST as localSync } from '../sync/route';
import { summarize, type SummarySettings } from '@/lib/insights';
import { DEFAULT_TARGET, DEFAULT_TCBR, DEFAULT_WEIGHTS } from '@/lib/math';
import { widgetCourses } from '@/lib/scriptable';
import { LOCAL_ERP_HEADER } from '@/lib/local-snapshot';
import { localJson } from '@/lib/local';
import type { ClientSnapshot } from '@/lib/db/snapshots';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/local/widget
 * Body: what /api/local/sync takes, plus { settings }.
 *
 * The Android app's background sync (every 3 minutes, signed in without Google): runs the
 * same pull as the Sync button and answers with the widget's figures too, so the phone
 * needs no copy of Attenly's maths. Like /api/local/sync it saves nothing.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const { settings, ...rest } = body as { settings?: Partial<SummarySettings> } & Record<string, unknown>;
  const res = await localSync(
    new Request(req.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rest) }),
  );
  const erp = res.headers.get(LOCAL_ERP_HEADER);
  const d = (await res.json().catch(() => ({}))) as { ok?: boolean; snapshot?: ClientSnapshot };
  if (!d.ok || !d.snapshot) return localJson(d, erp, { status: res.status });
  const s: SummarySettings = {
    target: settings?.target ?? DEFAULT_TARGET,
    weights: settings?.weights ?? DEFAULT_WEIGHTS,
    tcbr: settings?.tcbr ?? DEFAULT_TCBR,
  };
  return localJson(
    {
      ok: true,
      courses: widgetCourses(d.snapshot.attendance.map((x) => summarize(x, s))),
      target: s.target,
      syncedAt: new Date(d.snapshot.syncedAt).getTime(),
    },
    erp,
  );
}
