import { getGoogleUser, unauthorized } from '@/lib/auth';
import { creditsReader, programOf, programRanker } from '@/lib/klef';
import { interactiveLogin, pullAll, ErpRateLimited, isSessionExpiredError } from '@/lib/erp/full-sync';
import { withErpDeadline } from '@/lib/erp/client';
import { getLatestSnapshot, saveFullSnapshot, toClientSnapshot } from '@/lib/db/snapshots';
import { findAccount, getUser, linkAccount } from '@/lib/db/users';
import { saveErpSession } from '@/lib/db/erp-session';
import { termFromIds } from '@/lib/terms';
import { CORE_DATASETS } from '@/lib/sync-codes';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const LOGIN_STATUS: Record<string, number> = {
  captcha_expired: 422,
  bad_captcha: 422,
  bad_credentials: 401,
  rate_limited: 429,
};

function fail(status: number, code: string, error: string) {
  return Response.json({ ok: false, code, error }, { status });
}

/**
 * POST /api/erp/link-and-sync
 * Body: { universityId, password, captchaText, sessionToken, label? }
 *
 * Logs into the ERP with the captcha the person confirmed, pulls everything
 * for the current term, and only then saves the account against the
 * signed-in Google user. The password is encrypted (lib/db/password-seal.ts)
 * before it is written to the database.
 */
export async function POST(req: Request) {
  const me = await getGoogleUser();
  if (!me) return unauthorized();

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const str = (k: string, max: number) => (typeof body?.[k] === 'string' ? (body[k] as string).slice(0, max) : '');
  const universityId = str('universityId', 32).trim();
  const password = str('password', 128);
  const captchaText = str('captchaText', 16).trim();
  const sessionToken = str('sessionToken', 4096);
  const label = str('label', 40).trim();
  if (!universityId || !password || !captchaText || !sessionToken) {
    return fail(400, 'missing_fields', 'Fill in your University ID, password and the captcha.');
  }
  if (!/^[A-Za-z0-9]+$/.test(universityId)) {
    return fail(400, 'bad_id', 'A University ID is letters and digits only.');
  }

  // 1. Log in. A coded error is the ERP's own verdict and its words are the
  //    most useful message; anything else means the ERP couldn't be reached.
  // A busy ERP takes 30–45 seconds a page: every request here may wait until shortly
  // before the function's own limit instead of being cut off at a few seconds.
  const until = Date.now() + 270_000;
  let session: Awaited<ReturnType<typeof interactiveLogin>>;
  try {
    session = await withErpDeadline(until, () => interactiveLogin(universityId, password, captchaText, sessionToken));
  } catch (e) {
    if (e instanceof ErpRateLimited) return fail(429, 'rate_limited', e.message);
    const code = (e as { code?: string }).code;
    if (!code) {
      console.error('[api/erp/link-and-sync] login', e instanceof Error ? e.message : e);
      return fail(502, 'erp_unreachable', 'Attenly could not reach the ERP. Try again in a moment.');
    }
    return fail(LOGIN_STATUS[code] ?? 401, code, e instanceof Error ? e.message : 'The ERP did not accept the login.');
  }

  // 2. Pull and save, then remember the account.
  try {
    // Re-entering a password keeps the term chosen in Settings.
    const existing = await getUser(me.googleId);
    const chosen = existing ? findAccount(existing, universityId)?.term : null;
    // A first sync already takes a while: reading a trimester batch's site may add a few seconds.
    const programWait = { waitMs: 10_000 };
    const data = await withErpDeadline(until, () =>
      pullAll(session, chosen ? termFromIds(chosen, session.termOptions) : undefined, {
        registers: true,
        rank: programRanker(programWait),
        credits: creditsReader(programWait),
        // History can fill in on the next sync; the first numbers shouldn't wait on it.
        registersBy: until - 15_000,
        registersGraceMs: 45_000,
      }),
    );
    if (CORE_DATASETS.every((d) => data.failed.includes(d))) {
      return fail(502, 'erp_unreachable', 'The ERP accepted the login but returned no data. Try again in a moment.');
    }
    const previous = await getLatestSnapshot(me.googleId, universityId);
    const saved = await saveFullSnapshot({
      universityId,
      googleId: me.googleId,
      data,
      previous,
      termOptions: session.termOptions,
      program: await programOf(data.attendance.map((c) => c.code), programWait),
    });
    await linkAccount({
      googleId: me.googleId,
      email: me.email ?? '',
      name: me.name ?? undefined,
      universityId,
      password,
      label: label || undefined,
    });
    // Keep the session so the next sync does not pay for a captcha again.
    await saveErpSession(universityId, session).catch(() => undefined);
    return Response.json({ ok: true, universityId, snapshot: toClientSnapshot(saved) });
  } catch (e) {
    if (e instanceof ErpRateLimited) return fail(429, 'rate_limited', e.message);
    if (isSessionExpiredError(e)) return fail(502, 'failed', 'The ERP session dropped mid-sync. Try again.');
    console.error('[api/erp/link-and-sync] sync', e instanceof Error ? e.message : e);
    return fail(502, 'failed', 'Linking stopped partway. Try again in a moment.');
  }
}
