import { getGoogleUser, unauthorized } from '@/lib/auth';
import { getUser, prefsOf, setPrefs, type UserPrefs } from '@/lib/db/users';
import { cleanHolidays, cleanRoomChanges, isDay, MAX_HOLIDAYS, MAX_ROOM_CHANGES } from '@/lib/prefs';

export const dynamic = 'force-dynamic';

/**
 * PATCH /api/prefs — the per-user preferences that are not tied to one ERP account.
 * Body: any of
 *   { lastInstructionDay: 'YYYY-MM-DD' | null }   ends the Forecast window
 *   { holidays: Holiday[] }                         the Holidays tab, the whole list
 *   { roomChanges: RoomChange[] }                   Settings → Room changes, the whole list
 *
 * Stored on the user so they survive reloads, sign-outs and other devices. Answers
 * with every preference as saved.
 */
export async function PATCH(req: Request) {
  const me = await getGoogleUser();
  if (!me) return unauthorized();

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ ok: false, error: 'Nothing to change.' }, { status: 400 });
  }
  const patch: Partial<UserPrefs> = {};
  if ('lastInstructionDay' in body) {
    const day = body.lastInstructionDay;
    if (day !== null && !isDay(day)) return Response.json({ ok: false, error: 'Pick a real date.' }, { status: 400 });
    patch.lastInstructionDay = day as string | null;
  }
  if ('holidays' in body) {
    if (!Array.isArray(body.holidays) || body.holidays.length > MAX_HOLIDAYS * 2) {
      return Response.json({ ok: false, error: `Keep it to ${MAX_HOLIDAYS} holidays.` }, { status: 400 });
    }
    patch.holidays = cleanHolidays(body.holidays);
  }
  if ('roomChanges' in body) {
    if (!Array.isArray(body.roomChanges) || body.roomChanges.length > MAX_ROOM_CHANGES * 2) {
      return Response.json({ ok: false, error: `Keep it to ${MAX_ROOM_CHANGES} room changes.` }, { status: 400 });
    }
    patch.roomChanges = cleanRoomChanges(body.roomChanges);
  }
  if (Object.keys(patch).length === 0) return Response.json({ ok: false, error: 'Nothing to change.' }, { status: 400 });

  try {
    const saved = await setPrefs(me.googleId, patch);
    if (!saved) return Response.json({ ok: false, error: 'Link an ERP account first.' }, { status: 404 });
    const user = await getUser(me.googleId);
    return Response.json({ ok: true, ...prefsOf(user) });
  } catch (e) {
    console.error('[api/prefs]', e instanceof Error ? e.message : e);
    return Response.json({ ok: false, error: 'Attenly can’t reach its database right now.' }, { status: 503 });
  }
}
