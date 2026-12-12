import { getGoogleUser, unauthorized } from '@/lib/auth';
import { findAccount, getUser, makePrimary, removeAccount, setAccountLabel, setAccountTerm, setAccountTimings, viewAccounts } from '@/lib/db/users';
import { cleanTimings, MAX_PERIODS } from '@/lib/timings';
import { LABEL_MAX } from '@/lib/label';
import { deleteSnapshots } from '@/lib/db/snapshots';
import { clearErpSessions } from '@/lib/db/erp-session';
import { deleteRecords } from '@/lib/db/records';

export const dynamic = 'force-dynamic';

async function list(googleId: string) {
  const user = await getUser(googleId);
  return user ? viewAccounts(user) : [];
}

/** GET /api/erp/accounts — linked ERP accounts (never passwords). */
export async function GET() {
  const me = await getGoogleUser();
  if (!me) return unauthorized();
  return Response.json({ accounts: await list(me.googleId) });
}

const TERM_ID = /^[A-Za-z0-9 _-]{1,32}$/;

/**
 * PATCH /api/erp/accounts
 *   { universityId, primary: true }                       make an account the primary one
 *   { universityId, term: { academicyear, semesterid } }  sync that year and semester (ERP ids)
 *   { universityId, term: null }                          back to the newest term with attendance
 *   { universityId, label: 'Sister' }                     give the account a nickname
 *   { universityId, label: null }                         clear it (so does an empty string)
 *   { universityId, timings: [{ period, start, end }] }   when each period starts and ends (24-hour HH:MM)
 *   { universityId, timings: null }                       back to the ERP's or the programme's times
 */
export async function PATCH(req: Request) {
  const me = await getGoogleUser();
  if (!me) return unauthorized();
  const body = (await req.json().catch(() => ({}))) as { universityId?: unknown; primary?: unknown; term?: unknown; label?: unknown; timings?: unknown };
  if (typeof body.universityId !== 'string') {
    return Response.json({ ok: false, error: 'Say which account to change.' }, { status: 400 });
  }
  let found: boolean;
  if (body.primary === true) {
    found = await makePrimary(me.googleId, body.universityId);
  } else if ('label' in body) {
    const label = body.label;
    if (label !== null && (typeof label !== 'string' || label.trim().length > LABEL_MAX)) {
      return Response.json({ ok: false, error: `Keep the nickname to ${LABEL_MAX} characters.` }, { status: 400 });
    }
    found = await setAccountLabel(me.googleId, body.universityId, label);
  } else if ('timings' in body) {
    const t = body.timings;
    if (t !== null && (!Array.isArray(t) || t.length > MAX_PERIODS * 2)) {
      return Response.json({ ok: false, error: `Keep it to ${MAX_PERIODS} periods.` }, { status: 400 });
    }
    const clean = t === null ? [] : cleanTimings(t);
    if (t !== null && t.length > 0 && clean.length === 0) {
      return Response.json({ ok: false, error: 'Give each period a start before its end.' }, { status: 400 });
    }
    found = await setAccountTimings(me.googleId, body.universityId, clean.length > 0 ? clean : null);
  } else if ('term' in body) {
    const t = body.term as { academicyear?: unknown; semesterid?: unknown } | null;
    if (t !== null && !(typeof t?.academicyear === 'string' && TERM_ID.test(t.academicyear) && typeof t?.semesterid === 'string' && TERM_ID.test(t.semesterid))) {
      return Response.json({ ok: false, error: 'Pick an academic year and a semester.' }, { status: 400 });
    }
    found = await setAccountTerm(me.googleId, body.universityId, t ? { academicyear: t.academicyear as string, semesterid: t.semesterid as string } : null);
  } else {
    return Response.json({ ok: false, error: 'Nothing to change.' }, { status: 400 });
  }
  if (!found) return Response.json({ ok: false, error: 'That account isn’t linked.' }, { status: 404 });
  return Response.json({ ok: true, accounts: await list(me.googleId) });
}

/**
 * DELETE /api/erp/accounts?universityId=… — unlink an ERP account: removes
 * its saved password and every synced snapshot of it.
 */
export async function DELETE(req: Request) {
  const me = await getGoogleUser();
  if (!me) return unauthorized();
  const universityId = new URL(req.url).searchParams.get('universityId') ?? '';
  if (!universityId) return Response.json({ ok: false, error: 'Say which account to remove.' }, { status: 400 });
  const wipe = () => Promise.all([deleteSnapshots(me.googleId, universityId), deleteRecords(me.googleId, universityId)]);
  const linked = await getUser(me.googleId).then((u) => Boolean(u && findAccount(u, universityId))).catch(() => null);
  if (linked === null) return Response.json({ ok: false, error: 'Attenly can’t reach its database right now.' }, { status: 503 });
  if (!linked) return Response.json({ ok: false, error: 'That account isn’t linked.' }, { status: 404 });
  // Everything synced for it goes first, while it is still linked: if the database refuses,
  // the account stays and removing it again finishes the job.
  try {
    await wipe();
    await clearErpSessions(universityId);
  } catch (e) {
    console.error('[api/erp/accounts] unlink cleanup', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: 'Attenly couldn’t delete this account’s synced data just now, so it is still linked. Try again.' }, { status: 503 });
  }
  const removed = await removeAccount(me.googleId, universityId);
  if (!removed) return Response.json({ ok: false, error: 'That account isn’t linked.' }, { status: 404 });
  // A sync that finished in between saved again: delete once more now that it is unlinked.
  try {
    await wipe();
  } catch (e) {
    console.error('[api/erp/accounts] unlink cleanup', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: 'The account was removed, but some of its synced data couldn’t be deleted yet.' }, { status: 503 });
  }
  return Response.json({ ok: true, accounts: await list(me.googleId) });
}
