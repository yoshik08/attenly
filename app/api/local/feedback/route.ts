import { cleanAnswer, submitAllFeedback } from '@/lib/erp/feedback';
import { withErpDeadline } from '@/lib/erp/client';
import { localBody, localFailure, localJson, withLocalErp } from '@/lib/local';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/local/feedback
 * Body: { key, erp?, answer? }
 *
 * "Force submit" for a browser signed in without Google: answers every pending course
 * feedback form on the ERP with the option picked (Good when none is) and posts it
 * (lib/erp/feedback.ts). Writes to the ERP; only ever called from the button.
 */
export async function POST(req: Request) {
  const body = await localBody(req);
  try {
    const answer = cleanAnswer(body.answer);
    const { value, erp } = await withErpDeadline(Date.now() + 280_000, () => withLocalErp(body, (s) => submitAllFeedback(s, answer)));
    return localJson({ ok: true, run: value, at: new Date().toISOString() }, erp);
  } catch (e) {
    console.error('[api/local/feedback]', e instanceof Error ? e.message : e);
    return localFailure(e, 'The ERP didn’t answer, so no feedback was submitted. Try again in a moment.');
  }
}
