/**
 * The timetable as an iCalendar file (RFC 5545), for Apple Calendar (iCloud) and
 * Google Calendar. Each class is one weekly series in Asia/Kolkata time: back-to-back
 * periods of the same class are one event, like the Timetable screen draws them.
 * Times are the timetable's own: the ERP's printed ones, or the account's class timings
 * (lib/timings.ts applyTimings, done by the caller); a class with neither is left out
 * (and counted, so the screen can say so).
 *
 * Pure: the subscription feed (/api/calendar, Google sign-in) and the file download
 * (signed in without Google, posted to the same route) both build the file here.
 */
import { endOf, minutesOf, periodOrder, sortPeriods, startOf, WEEK } from './insights';
import { COMPONENT_LABELS, type ComponentKey } from './math';
import type { FacultyMap } from './faculty';
import type { TimetableDay, TimetablePeriod } from './erp/parsers';
import { holidayOn, roomOn, type Holiday, type RoomChange } from './prefs';

export const CALENDAR_TZ = 'Asia/Kolkata';
/** IST is UTC+5:30 all year (India has no daylight saving). */
const IST_MINUTES = 330;

/** One weekly class: a course's back-to-back periods of one type in one room. */
export interface CalendarClass {
  /** "Mon" … "Sat". */
  day: string;
  code: string;
  type: ComponentKey | null;
  room: string;
  /** First and last period numbers. */
  from: number;
  to: number;
  /** Minutes after midnight, IST. */
  start: number;
  end: number;
}

/** Every class of the week with a known start and end; `untimed` counts the ones left out. */
export function calendarClasses(timetable: readonly TimetableDay[]): { classes: CalendarClass[]; untimed: number } {
  const classes: CalendarClass[] = [];
  let untimed = 0;
  for (const d of timetable) {
    if (!WEEK.includes(d.day as (typeof WEEK)[number])) continue;
    const blocks: { code: string; type: ComponentKey | null; room: string; from: number; to: number; periods: TimetablePeriod[] }[] = [];
    for (const p of sortPeriods(d.periods)) {
      if (!p.subjectCode) continue;
      const n = periodOrder(p);
      const last = blocks[blocks.length - 1];
      if (last && last.code === p.subjectCode && last.type === p.type && last.room === p.room && n === last.to + 1 && runsOn(last.periods[last.periods.length - 1], p)) {
        last.to = n;
        last.periods.push(p);
      } else {
        blocks.push({ code: p.subjectCode, type: p.type, room: p.room, from: n, to: n, periods: [p] });
      }
    }
    for (const b of blocks) {
      const start = minutesOf(startOf(b.periods[0]));
      const end = minutesOf(endOf(b.periods[b.periods.length - 1]));
      if (start == null || end == null || end <= start) {
        untimed++;
        continue;
      }
      classes.push({ day: d.day, code: b.code, type: b.type, room: b.room, from: b.from, to: b.to, start, end });
    }
  }
  return { classes, untimed };
}

/**
 * Whether period `b` carries straight on from `a`: both timed with no gap between them (a
 * break in between makes two events, not one that blocks the break), or both untimed. A
 * timed period never merges with an untimed one, which would leave the block without a start or an end.
 */
function runsOn(a: TimetablePeriod, b: TimetablePeriod): boolean {
  const aEnd = minutesOf(endOf(a));
  const bStart = minutesOf(startOf(b));
  const aTimed = minutesOf(startOf(a)) != null && aEnd != null;
  const bTimed = bStart != null && minutesOf(endOf(b)) != null;
  if (aTimed !== bTimed) return false;
  return !aTimed || aEnd === bStart;
}

/* ------------------------------------------------------------------ */
/* Days                                                                */
/* ------------------------------------------------------------------ */

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar day "YYYY-MM-DD", not "2026-13-45". */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function utcOf(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function addDays(day: string, n: number): string {
  const d = utcOf(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Today's date in India, wherever this runs (the server is in UTC). */
export function istToday(now = new Date()): string {
  return new Date(now.getTime() + IST_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** The first date on or after `day` that falls on `weekday` ("Mon"). */
function onOrAfter(day: string, weekday: string): string {
  const want = WEEK.indexOf(weekday as (typeof WEEK)[number]);
  const have = utcOf(day).getUTCDay();
  return addDays(day, (want - have + 7) % 7);
}

/**
 * The span a live calendar covers: from the term's first recorded class (so past weeks
 * stay on the calendar) to the last instruction day when it is set and still ahead,
 * else ten weeks from today. The feed is fetched again every few hours, so that end
 * keeps moving forward. A last instruction day already behind that falls inside this
 * term (a trimester whose teaching weeks are over) ends the calendar there: no more
 * weeks are added after it. One from before the term's first class is last term's, and
 * doesn't count.
 */
export function feedSpan(opts: { today: string; classDates?: readonly string[]; lastInstructionDay?: string | null }): { from: string; until: string } {
  const { today } = opts;
  const floor = addDays(today, -26 * 7);
  let from = today;
  for (const d of opts.classDates ?? []) if (isDay(d) && d < from && d >= floor) from = d;
  const last = opts.lastInstructionDay;
  const until =
    last && isDay(last) && last >= today && last <= addDays(today, 365)
      ? last
      : last && isDay(last) && last < today && last >= from && from < today
        ? last
        : addDays(today, 10 * 7);
  return { from, until };
}

/** A downloaded file's default end: the last instruction day when it is ahead, else sixteen weeks out. */
export function defaultUntil(today: string, lastInstructionDay?: string | null): string {
  return lastInstructionDay && isDay(lastInstructionDay) && lastInstructionDay >= today ? lastInstructionDay : addDays(today, 16 * 7);
}

/* ------------------------------------------------------------------ */
/* The file                                                            */
/* ------------------------------------------------------------------ */

/** TEXT values: backslash, semicolon, comma and line breaks are escaped. */
function text(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

const encoder = new TextEncoder();

/** Lines longer than 75 octets fold onto continuation lines starting with a space, never inside a character. */
function fold(line: string): string {
  if (encoder.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    const limit = out.length === 0 ? 75 : 74; // continuation lines spend one octet on the leading space
    if (bytes + n > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** FNV-1a, twice with different seeds: a stable, opaque id that runs the same in the browser and on the server. */
function hash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 2) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

const pad = (n: number) => String(n).padStart(2, '0');
/** "2026-11-30" + 490 minutes → "20261130T081000" (local to TZID). */
const local = (day: string, minutes: number) => `${day.replace(/-/g, '')}T${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}00`;
/** The end of `day` in India, as UTC (an RRULE's UNTIL must be UTC when DTSTART has a TZID). */
const untilUtc = (day: string) => `${day.replace(/-/g, '')}T182959Z`;
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export interface IcsInput {
  timetable: readonly TimetableDay[];
  /** Course code → title as the app shows it. */
  titles: Readonly<Record<string, string>>;
  faculty?: FacultyMap;
  /** Weekly series start on the first matching weekday on or after this day (YYYY-MM-DD). */
  from: string;
  /** …and repeat through this day, inclusive. */
  until: string;
  /** The calendar's name in Calendar / Google Calendar. */
  name: string;
  /** Seeds the event ids, so the same class keeps its id across refreshes (and differs between accounts). */
  seed: string;
  now?: Date;
  /** For a subscription: how often calendar apps should fetch it again. */
  refreshHours?: number;
  /** Saved holidays: their classes are left out of each series (EXDATE). */
  holidays?: readonly Holiday[];
  /** Rooms renamed in Settings: every class in a changed room gets the updated one as its LOCATION. */
  roomChanges?: readonly RoomChange[];
  /**
   * For a live feed: the weekly series start here (today) instead of at `from`, and the weeks
   * before it are the classes the registers recorded (`past`), each on its own, so a timetable
   * that changed since doesn't rewrite what already happened.
   */
  seriesFrom?: string;
  past?: readonly { date: string; code: string; period: string; component: string }[];
}

export function timetableIcs(input: IcsInput): { ics: string; events: number; untimed: number } {
  const { classes, untimed } = calendarClasses(input.timetable);
  const now = input.now ?? new Date();
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Attenly//KL timetable//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${text(input.name)}`,
    `X-WR-TIMEZONE:${CALENDAR_TZ}`,
    `X-WR-CALDESC:${text('Your KL ERP timetable, from Attenly.')}`,
  ];
  if (input.refreshHours) {
    lines.push(`REFRESH-INTERVAL;VALUE=DURATION:PT${input.refreshHours}H`, `X-PUBLISHED-TTL:PT${input.refreshHours}H`);
  }
  lines.push(
    'BEGIN:VTIMEZONE',
    `TZID:${CALENDAR_TZ}`,
    `X-LIC-LOCATION:${CALENDAR_TZ}`,
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0530',
    'TZOFFSETTO:+0530',
    'TZNAME:IST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  );

  let events = 0;
  const seriesFrom = input.seriesFrom && input.seriesFrom > input.from ? input.seriesFrom : input.from;
  if (seriesFrom > input.from) {
    for (const e of pastEvents(input, seriesFrom)) {
      const title = input.titles[e.code] || e.code;
      const type = e.type ? COMPONENT_LABELS[e.type] : 'Class';
      const who = e.type ? input.faculty?.[e.code]?.[e.type] : undefined;
      const periods = e.to > e.from ? `Periods ${e.from}–${e.to}` : `Period ${e.from}`;
      const room = e.room ? roomOn(input.roomChanges, e.room).room : '';
      const description = [`${e.code} · ${type} · ${periods}`, who ? `Faculty: ${who}` : '', 'A class your KL ERP register recorded, via Attenly.']
        .filter(Boolean)
        .join('\n');
      lines.push(
        'BEGIN:VEVENT',
        `UID:${hash(`${input.seed}|${e.date}|${e.from}|${e.code}|${e.type ?? ''}`)}@attenly`,
        `DTSTAMP:${stamp(now)}`,
        `DTSTART;TZID=${CALENDAR_TZ}:${local(e.date, e.start)}`,
        `DTEND;TZID=${CALENDAR_TZ}:${local(e.date, e.end)}`,
        `SUMMARY:${text(`${title} · ${type}`)}`,
        ...(room ? [`LOCATION:${text(`Room ${room}`)}`] : []),
        `DESCRIPTION:${text(description)}`,
        'TRANSP:OPAQUE',
        'END:VEVENT',
      );
      events++;
    }
  }
  for (const c of classes) {
    const first = onOrAfter(seriesFrom, c.day);
    if (first > input.until) continue;
    const uid = `${hash(`${input.seed}|${c.day}|${c.from}|${c.code}|${c.type ?? ''}`)}@attenly`;
    // The dates of this series that fall on a holiday.
    const skipped: string[] = [];
    for (let day = first; day <= input.until; day = addDays(day, 7)) {
      if (holidayOn(input.holidays, day)) skipped.push(day);
    }
    // The room it meets in now, if the timetable's room was changed in Settings.
    const room = roomOn(input.roomChanges, c.room).room;
    const title = input.titles[c.code] || c.code;
    const type = c.type ? COMPONENT_LABELS[c.type] : 'Class';
    const who = c.type ? input.faculty?.[c.code]?.[c.type] : undefined;
    const periods = c.to > c.from ? `Periods ${c.from}–${c.to}` : `Period ${c.from}`;
    const description = [`${c.code} · ${type} · ${periods}`, who ? `Faculty: ${who}` : '', 'From your KL ERP timetable, via Attenly.']
      .filter(Boolean)
      .join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;TZID=${CALENDAR_TZ}:${local(first, c.start)}`,
      `DTEND;TZID=${CALENDAR_TZ}:${local(first, c.end)}`,
      `RRULE:FREQ=WEEKLY;UNTIL=${untilUtc(input.until)}`,
      ...(skipped.length > 0 ? [`EXDATE;TZID=${CALENDAR_TZ}:${skipped.map((d) => local(d, c.start)).join(',')}`] : []),
      `SUMMARY:${text(`${title} · ${type}`)}`,
      ...(room ? [`LOCATION:${text(`Room ${room}`)}`] : []),
      `DESCRIPTION:${text(description)}`,
      'TRANSP:OPAQUE',
      'END:VEVENT',
    );
    events++;
  }
  lines.push('END:VCALENDAR');
  return { ics: lines.map(fold).join('\r\n') + '\r\n', events, untimed };
}

const KEYS = new Set(['L', 'T', 'P', 'S']);

/**
 * The classes the registers recorded from `input.from` up to (not including) `before`, as
 * timed events: back-to-back periods of one course and type on one day are one event. A
 * period's time is the timetable's for that period number (any day's), its room the
 * timetable's for that course and period on that weekday; a period no time is known for is left out.
 */
function pastEvents(input: IcsInput, before: string) {
  const times = new Map<number, { start: number; end: number }>();
  const rooms = new Map<string, string>();
  for (const d of input.timetable) {
    for (const p of d.periods) {
      const n = periodOrder(p);
      const start = minutesOf(startOf(p));
      const end = minutesOf(endOf(p));
      if (start != null && end != null && end > start && !times.has(n)) times.set(n, { start, end });
      if (p.room) rooms.set(`${d.day}|${n}|${p.subjectCode}`, p.room);
    }
  }
  const byDay = new Map<string, { code: string; type: ComponentKey | null; n: number }[]>();
  const seen = new Set<string>();
  for (const r of input.past ?? []) {
    if (!isDay(r.date) || r.date < input.from || r.date >= before || !r.code) continue;
    const n = parseInt(String(r.period).replace(/\D/g, ''), 10);
    if (!Number.isFinite(n) || !times.has(n)) continue;
    const type = KEYS.has(r.component?.toUpperCase()) ? (r.component.toUpperCase() as ComponentKey) : null;
    const id = `${r.date}|${n}|${r.code}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const list = byDay.get(r.date) ?? [];
    list.push({ code: r.code, type, n });
    byDay.set(r.date, list);
  }
  const out: { date: string; code: string; type: ComponentKey | null; room: string; from: number; to: number; start: number; end: number }[] = [];
  for (const [date, list] of [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const weekday = WEEK[utcOf(date).getUTCDay()];
    list.sort((a, b) => a.n - b.n);
    for (const c of list) {
      const t = times.get(c.n)!;
      const room = rooms.get(`${weekday}|${c.n}|${c.code}`) ?? '';
      const last = out[out.length - 1];
      if (last && last.date === date && last.code === c.code && last.type === c.type && last.room === room && last.to + 1 === c.n && last.end === t.start) {
        last.to = c.n;
        last.end = t.end;
      } else {
        out.push({ date, code: c.code, type: c.type, room, from: c.n, to: c.n, start: t.start, end: t.end });
      }
    }
  }
  return out;
}
