import { getGoogleUser, unauthorized } from '@/lib/auth';
import { getUser } from '@/lib/db/users';
import { syncAccount } from '@/lib/sync';
import { SYNC_STATUS } from '@/lib/sync-codes';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * POST /api/erp/hard-sync
 * Body: { universityId?: string, mode?: 'force' | 'auto' | 'patient' }
 *
 * 'force' (the sync button) always pulls fresh data. It answers within five seconds: the
 * saved ERP session is reused when there is one, the term probe is skipped when the term
 * has not changed, and whatever the ERP has not answered by then is reported as 'erp_slow'
 * instead of left spinning. 'auto' (the app's background refresh) only does so when the
 * latest cloud snapshot is older than three minutes, otherwise it returns that snapshot.
 *
 * 'patient' is Force sync: one sync that waits for a slow ERP (30–45 seconds a page when it
 * is busy) for up to PATIENT_BUDGET_MS, without asking it for anything twice. Another sync
 * of the account already running is waited for, not answered 'busy'. 'persist', what the
 * previous build's Force sync sent once per try, is read as 'patient'.
 */
export async function POST(req: Request) {
  const me = await getGoogleUser();
  if (!me) return unauthorized();

  const body = (await req.json().catch(() => ({}))) as { universityId?: unknown; mode?: unknown };
  const universityId = typeof body.universityId === 'string' ? body.universityId : null;
  const patient = body.mode === 'patient' || body.mode === 'persist';
  const force = body.mode !== 'auto';

  try {
    const user = await getUser(me.googleId);
    if (!user) return Response.json({ ok: false, code: 'no_account', error: 'No ERP account is linked yet.' }, { status: 404 });
    const result = patient
      ? await syncAccount({ user, universityId, force: true, patient: true })
      : await syncAccount({ user, universityId, force, manual: force, reuseSession: true });
    return Response.json(
      { ok: result.ok, code: result.code, error: result.ok ? undefined : result.message, snapshot: result.snapshot },
      { status: result.ok ? 200 : (SYNC_STATUS[result.code] ?? 502) },
    );
  } catch (e) {
    console.error('[api/erp/hard-sync]', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, code: 'db_unavailable', error: 'Attenly can’t reach its database right now.' }, { status: 503 });
  }
}
