/**
 * Class timings: when each period of the day starts and ends.
 *
 * A period's time comes from the first of these that knows it:
 *   1. the times saved for the ERP account (Settings → Class timings)
 *   2. the time the ERP printed on the timetable itself
 *   3. the bell schedule of a programme Attenly knows (KNOWN_TIMINGS)
 * A period none of them knows has no time. The app then shows it by its number, and
 * Up next moves past it as that day's attendance is marked (lib/insights.ts).
 *
 * Times are stored as 24-hour "HH:MM". The ERP prints afternoons on a 12-hour clock
 * without am/pm ("1:20"); minutesOf in lib/insights.ts reads both.
 *
 * Pure and dependency-light: the browser, the server and the calendar feed share it.
 */
import type { TimetableDay, TimetablePeriod } from './erp/parsers';
import type { ProgramInfo } from './program';
import { programName } from './program';
import { minutesOf } from './insights';

export interface PeriodTime {
  /** The period number, 1 for P1. */
  period: number;
  /** "08:10" */
  start: string;
  /** "09:00" */
  end: string;
}

/** The most periods a day can be given times for. */
export const MAX_PERIODS = 16;

/** "8:10", "08:10" or "13:20" as "08:10"; null when it is not a time of day. */
export function hhmm(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Timings as stored: one entry per period (1–MAX_PERIODS), each with a start before its
 * end, sorted by period. Anything unreadable is left out, never thrown.
 */
export function cleanTimings(input: unknown): PeriodTime[] {
  if (!Array.isArray(input)) return [];
  const byPeriod = new Map<number, PeriodTime>();
  for (const raw of input.slice(0, MAX_PERIODS * 2)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const period = typeof r.period === 'number' ? r.period : Number(r.period);
    if (!Number.isInteger(period) || period < 1 || period > MAX_PERIODS) continue;
    const start = hhmm(r.start);
    const end = hhmm(r.end);
    if (!start || !end || minutes(start) >= minutes(end)) continue;
    byPeriod.set(period, { period, start, end });
  }
  return [...byPeriod.values()].sort((a, b) => a.period - b.period);
}

/**
 * Bell schedules Attenly can assume for a whole programme. The Y25 B.Tech PBL (trimester)
 * batch's is the one its maintainer attends; any other student enters their own.
 */
export const KNOWN_TIMINGS: readonly { batch: string; mode: ProgramInfo['mode']; timings: readonly PeriodTime[] }[] = [
  {
    batch: '25',
    mode: 'pbl',
    timings: [
      { period: 1, start: '08:10', end: '09:00' },
      { period: 2, start: '09:00', end: '09:50' },
      { period: 3, start: '10:00', end: '10:50' },
      { period: 4, start: '10:50', end: '11:40' },
      { period: 5, start: '11:50', end: '12:40' },
      { period: 6, start: '12:40', end: '13:20' },
      { period: 7, start: '13:20', end: '14:10' },
      { period: 8, start: '14:10', end: '15:00' },
      { period: 9, start: '15:00', end: '15:50' },
    ],
  },
];

/** The bell schedule a programme is known to follow, if any. */
export function knownTimingsFor(program: ProgramInfo | null | undefined): readonly PeriodTime[] | null {
  if (!program) return null;
  return KNOWN_TIMINGS.find((k) => k.batch === program.batch && k.mode === program.mode)?.timings ?? null;
}

/** Where the times the app shows come from. */
export type TimingSource = 'saved' | 'programme' | 'none';

export interface Timings {
  /** Times saved for the account; they win over everything. */
  saved: PeriodTime[];
  /** The programme's bell schedule, used where neither the account nor the ERP has a time. */
  known: readonly PeriodTime[];
  source: TimingSource;
  /** "Y25 B.Tech PBL" when the programme's schedule is in use. */
  programme: string | null;
}

/** The timings in force for an account: its saved ones, else its programme's, else none. */
export function timingsFor(saved: unknown, program: ProgramInfo | null | undefined): Timings {
  const own = cleanTimings(saved);
  const known = knownTimingsFor(program) ?? [];
  return {
    saved: own,
    known,
    source: own.length > 0 ? 'saved' : known.length > 0 ? 'programme' : 'none',
    programme: known.length > 0 && program ? programName(program) : null,
  };
}

/** The period number of a timetable slot ("P5" → 5); null for a label without one. */
export function periodNumber(p: Pick<TimetablePeriod, 'period'>): number | null {
  const n = parseInt(p.period.replace(/\D/g, ''), 10);
  return Number.isNaN(n) ? null : n;
}

/**
 * The timetable with every period's start and end filled in from `t` where it knows them.
 * A period nothing knows keeps the ERP's own (usually empty) times.
 */
export function applyTimings(timetable: readonly TimetableDay[], t: Timings): TimetableDay[] {
  if (t.saved.length === 0 && t.known.length === 0) return timetable as TimetableDay[];
  const saved = new Map(t.saved.map((x) => [x.period, x]));
  const known = new Map(t.known.map((x) => [x.period, x]));
  return timetable.map((d) => ({
    ...d,
    periods: d.periods.map((p) => {
      const n = periodNumber(p);
      const own = n != null ? saved.get(n) : undefined;
      if (own) return { ...p, start: own.start, end: own.end };
      if (p.start?.trim() && p.end?.trim()) return p;
      const fallback = n != null ? known.get(n) : undefined;
      return fallback ? { ...p, start: fallback.start, end: fallback.end } : p;
    }),
  }));
}

/** The highest period number on the timetable: how many periods a day has, as far as the ERP shows. */
export function periodCount(timetable: readonly TimetableDay[]): number {
  let max = 0;
  for (const d of timetable) for (const p of d.periods) max = Math.max(max, periodNumber(p) ?? 0);
  return Math.min(max, MAX_PERIODS);
}

/** Whether a slot has a time to show. */
export function isTimed(p: Pick<TimetablePeriod, 'start'>): boolean {
  return Boolean(p.start?.trim());
}

/** Minutes after midnight as "HH:MM". */
function clock24(m: number): string {
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** The times the ERP itself printed for each period number (24-hour), where it did. */
export function erpTimesOf(timetable: readonly TimetableDay[]): Map<number, { start: string; end: string }> {
  const out = new Map<number, { start: string; end: string }>();
  for (const d of timetable) {
    for (const p of d.periods) {
      const n = periodNumber(p);
      if (n == null || out.has(n)) continue;
      const s = minutesOf(p.start ?? '');
      const e = minutesOf(p.end ?? '');
      if (s != null && e != null && e > s) out.set(n, { start: clock24(s), end: clock24(e) });
    }
  }
  return out;
}

/**
 * What Settings shows for periods 1…count: the saved time, else the ERP's, else the
 * programme's, else blank.
 */
export function timingRows(count: number, timetable: readonly TimetableDay[], t: Timings): { period: number; start: string; end: string; from: 'saved' | 'erp' | 'programme' | null }[] {
  const erp = erpTimesOf(timetable);
  const saved = new Map(t.saved.map((x) => [x.period, x]));
  const known = new Map(t.known.map((x) => [x.period, x]));
  return Array.from({ length: Math.min(count, MAX_PERIODS) }, (_, i) => {
    const period = i + 1;
    const own = saved.get(period);
    if (own) return { period, start: own.start, end: own.end, from: 'saved' as const };
    const printed = erp.get(period);
    if (printed) return { period, ...printed, from: 'erp' as const };
    const k = known.get(period);
    if (k) return { period, start: k.start, end: k.end, from: 'programme' as const };
    return { period, start: '', end: '', from: null };
  });
}
