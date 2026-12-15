import { coded, pullAll } from '@/lib/erp/full-sync';
import { withErpDeadline } from '@/lib/erp/client';
import { localBody, localJson, openLogin, signedOut, withLocalErp } from '@/lib/local';
import { snapshotFromPull, termIdsOf } from '@/lib/local-snapshot';
import { withPersonalGpaDisplay } from '@/lib/gpa-display';
import { classifySyncError, CORE_DATASETS, SYNC_MESSAGES, SYNC_STATUS } from '@/lib/sync-codes';
import { termFromIds } from '@/lib/terms';
import { creditsReader, programOf, programRanker } from '@/lib/klef';
import { MANUAL_BUDGET_MS, PATIENT_BUDGET_MS } from '@/lib/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/local/sync
 * Body: { key, erp?, term?, reuse?, running? }
 *
 * The Sync button of a browser signed in without Google. Opens its sealed login, reuses
 * its sealed ERP session when the ERP still honours it (otherwise logs in, reading the
 * captcha in-process) and pulls everything, registers included. Saves nothing: the
 * browser gets this pull's snapshot and the datasets that failed, and keeps the older
 * values of those itself (lib/local-snapshot.ts).
 *
 *   term   the year and semester picked in Settings (ERP ids), or absent for automatic
 *   reuse  the term the browser shows now, when it had attendance: pulled at once while
 *          only the terms newer than it are checked
 *   running  that term held a class in the last few days and, for a trimester student, still
 *          has teaching weeks left (lib/program.ts hintIsRunning), so the newer terms are not
 *          asked about at all
 *   trimester  the browser's copy says this is a trimester (PBL) student: terms are ranked by
 *          trimester, and the shown year's other semesters are asked about too
 *   patient  Force sync: every ERP request may wait until shortly before the function's own
 *          limit (a busy ERP takes 30–45 seconds a page) instead of the usual two and a half minutes
 *   manual  Sync now: answers within five seconds like the cloud's button (lib/sync.ts
 *          MANUAL_BUDGET_MS); whatever the ERP hasn't answered by then is 'erp_slow'
 *
 * The answer's snapshot carries the trimester programme of the term's courses
 * (lib/klef.ts), read from the stored copy of the batch's site.
 */
export async function POST(req: Request) {
  const body = await localBody(req);
  if (!openLogin(body.key)) return signedOut();
  const picked = termIdsOf(body.term);
  const reuse = termIdsOf(body.reuse);
  // The year's label as the browser saw it, so a renumbered year id isn't trusted (pullAll).
  const reuseLabel = (body.reuse as { yearLabel?: unknown } | null)?.yearLabel;
  const seenLabel = typeof reuseLabel === 'string' && reuseLabel.length <= 32 ? reuseLabel : undefined;

  // How long the ERP may take: a slow page is waited for, never cut off and asked again.
  // Sync now keeps the button's promise of an answer within five seconds.
  const manual = body.manual === true && body.patient !== true;
  const until = Date.now() + (body.patient === true ? PATIENT_BUDGET_MS : manual ? MANUAL_BUDGET_MS : 150_000);
  try {
    const { value, erp, universityId } = await withErpDeadline(until, () => withLocalErp(body, async (s) => {
      const term = picked ? termFromIds(picked, s.termOptions) : undefined;
      // The term shown now is pulled at once; only the terms newer than it are checked alongside.
      const hint = !picked && reuse ? { ...termFromIds(reuse, s.termOptions), ...(seenLabel ? { yearLabel: seenLabel } : {}) } : undefined;
      // The browser's Sync button: the programme comes from the stored copy, never a wait on the site.
      const rank = !hint || body.trimester === true ? programRanker({ waitMs: 0 }) : undefined;
      const data = await pullAll(s, term, { registers: true, hint, hintRunning: body.running === true, rank, credits: creditsReader({ waitMs: 0 }), registersBy: until - (manual ? 500 : 5_000), registersGraceMs: 45_000 });
      return { data, termOptions: s.termOptions };
    }));
    const { data, termOptions } = value;
    if (CORE_DATASETS.every((d) => data.failed.includes(d))) {
      if (manual && Date.now() >= until - 250) throw coded('The ERP is slow right now. Attenly kept the numbers it has. Force sync waits for it as long as it takes.', 'erp_slow');
      throw coded(SYNC_MESSAGES.erp_unreachable, 'erp_unreachable');
    }
    const program = await programOf(data.attendance.map((c) => c.code), { waitMs: 1_500 });
    const snapshot = withPersonalGpaDisplay(snapshotFromPull(universityId, data, termOptions, program));
    return localJson({ ok: true, code: 'synced', snapshot, failed: data.failed }, erp);
  } catch (e) {
    const code = (e as { code?: string }).code === 'needs_password' ? 'needs_password' : classifySyncError(e);
    if (code === 'needs_password') return signedOut();
    console.error(`[api/local/sync] ${code}:`, e instanceof Error ? e.message : e);
    return Response.json({ ok: false, code, error: SYNC_MESSAGES[code] }, { status: SYNC_STATUS[code] ?? 502 });
  }
}
