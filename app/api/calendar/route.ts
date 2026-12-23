import { getLatestSnapshot } from '@/lib/db/snapshots';
import { findAccount, getUser, prefsOf } from '@/lib/db/users';
import { applyTimings, timingsFor } from '@/lib/timings';
import { cleanProgram, instructionEnd, lastTeachingWeekday, teachingWeekdays } from '@/lib/program';
import { cleanHolidays, cleanRoomChanges } from '@/lib/prefs';
import { getRecord } from '@/lib/db/records';
import { verifyCalendar } from '@/lib/calendar-token';
import { facultyOf, type FacultyMap } from '@/lib/faculty';
import { feedSpan, isDay, istToday, timetableIcs, addDays } from '@/lib/ics';
import { courseTitle } from '@/lib/insights';
import type { CoursesData } from '@/lib/erp/records';
import type { TimetableDay, TimetablePeriod } from '@/lib/erp/parsers';
import type { ComponentKey } from '@/lib/math';

export const dynamic = 'force-dynamic';

const NAME = 'KL timetable (Attenly)';
/** Calendar apps are asked to fetch the feed again this often. */
const REFRESH_HOURS = 6;

function calendarResponse(ics: string, download: boolean): Response {
  return new Response(ics, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="attenly-timetable.ics"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const plain = (msg: string, status: number) =>
  new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/**
 * GET ?t=<token>[&dl=1] — the live feed Apple Calendar (iCloud) and Google Calendar
 * subscribe to: the account's latest synced timetable, refreshed on every fetch.
 * The token (lib/calendar-token) is the only key; /api/calendar/link mints it.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const claims = verifyCalendar(url.searchParams.get('t') ?? '');
  if (!claims) return plain('This calendar link is not valid. Make a new one on Attenly’s Timetable screen.', 401);
  try {
    const [snap, user, courses] = await Promise.all([
      getLatestSnapshot(claims.g, claims.u),
      getUser(claims.g),
      getRecord(claims.g, claims.u, 'courses').catch(() => null),
    ]);
    if (!snap || !user) return plain('Nothing synced for this account yet.', 404);
    const titles: Record<string, string> = {};
    for (const s of snap.attendance ?? []) titles[s.code] = courseTitle(s.title, s.code);
    const term = snap.term;
    const yearLabel = term.yearLabel || snap.termOptions?.years.find((y) => y.id === term.academicyear)?.label || '';
    const faculty = facultyOf((courses?.data as CoursesData | undefined)?.classes, { yearLabel, semester: term.semester }, snap.timetable);
    const today = istToday();
    const { holidays, roomChanges } = prefsOf(user);
    const program = cleanProgram(snap.program);
    // The account's class timings (or its programme's): a class no one gave a time is left out.
    const timetable = applyTimings(snap.timetable ?? [], timingsFor(findAccount(user, claims.u)?.timings, program));
    const classDates = (snap.classes ?? []).map((c) => c.date);
    // The picked last instruction day, else a trimester's estimate.
    const end = instructionEnd({ saved: user.lastInstructionDay, program, classDates, today, holidays, lastWeekday: lastTeachingWeekday(timetable), weekdays: teachingWeekdays(timetable) });
    const span = feedSpan({ today, classDates, lastInstructionDay: end.day });
    const { ics } = timetableIcs({
      holidays,
      roomChanges,
      timetable,
      titles,
      faculty,
      ...span,
      // The weeks behind are what the registers recorded, not today's timetable laid over them.
      seriesFrom: today,
      past: snap.classes ?? [],
      name: NAME,
      seed: `${claims.g}|${claims.u}`,
      refreshHours: REFRESH_HOURS,
    });
    return calendarResponse(ics, url.searchParams.get('dl') === '1');
  } catch (e) {
    console.error('[api/calendar]', e instanceof Error ? e.message : e);
    return plain('Attenly can’t reach its database right now.', 503);
  }
}

/* ------------------------------------------------------------------ */
/* Signed in without Google: the browser posts its own timetable       */
/* ------------------------------------------------------------------ */

const KEYS = new Set(['L', 'T', 'P', 'S']);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Only the fields a calendar uses, capped, from whatever the form carried. */
function cleanTimetable(v: unknown): TimetableDay[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 7).map((d) => {
    const day = (d ?? {}) as { day?: unknown; periods?: unknown };
    const periods = Array.isArray(day.periods) ? day.periods.slice(0, 24) : [];
    return {
      day: str(day.day, 3),
      periods: periods.map((p): TimetablePeriod => {
        const x = (p ?? {}) as Record<string, unknown>;
        const type = str(x.type, 1).toUpperCase();
        return {
          period: str(x.period, 8),
          start: str(x.start, 8),
          end: str(x.end, 8),
          subjectCode: str(x.subjectCode, 24),
          subjectTitle: '',
          room: str(x.room, 40),
          faculty: '',
          type: KEYS.has(type) ? (type as ComponentKey) : null,
        };
      }),
    };
  });
}

function cleanStrings(v: unknown, max: number): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v).slice(0, 40)) if (typeof x === 'string') out[k.slice(0, 24)] = x.slice(0, max);
  return out;
}

function cleanFaculty(v: unknown): FacultyMap {
  const out: FacultyMap = {};
  if (!v || typeof v !== 'object') return out;
  for (const [code, row] of Object.entries(v).slice(0, 40)) {
    const r = cleanStrings(row, 160);
    const types: FacultyMap[string] = {};
    for (const [k, name] of Object.entries(r)) if (KEYS.has(k)) types[k as ComponentKey] = name;
    out[code.slice(0, 24)] = types;
  }
  return out;
}

/**
 * POST (a form: `data` = {timetable, titles, faculty, from, until, holidays, roomChanges}, `dl` = '1' to download)
 * — the same file for a browser signed in without Google, where the server keeps nothing.
 * A form post rather than a download made in the page, so iPhone Safari opens it straight
 * in Calendar ("Add All"), the way it opens a calendar link. It only formats what it is sent.
 */
export async function POST(req: Request) {
  let raw: unknown;
  let download = false;
  try {
    const form = await req.formData();
    download = form.get('dl') === '1';
    const data = form.get('data');
    if (typeof data !== 'string' || data.length > 200_000) return plain('Nothing to put in a calendar.', 400);
    raw = JSON.parse(data);
  } catch {
    return plain('Nothing to put in a calendar.', 400);
  }
  const body = (raw ?? {}) as Record<string, unknown>;
  const today = istToday();
  const from = isDay(body.from) && body.from >= addDays(today, -366) ? body.from : today;
  const until = isDay(body.until) && body.until >= from && body.until <= addDays(from, 400) ? body.until : null;
  if (!until) return plain('Pick an end date within a year of the start.', 400);
  const timetable = cleanTimetable(body.timetable);
  const { ics, events } = timetableIcs({
    timetable,
    titles: cleanStrings(body.titles, 160),
    faculty: cleanFaculty(body.faculty),
    from,
    until,
    name: NAME,
    seed: str(body.seed, 64) || 'local',
    holidays: cleanHolidays(body.holidays),
    roomChanges: cleanRoomChanges(body.roomChanges),
  });
  if (events === 0) return plain('Your timetable has no classes with a known time to add.', 422);
  return calendarResponse(ics, download);
}
