/**
 * Forecast's model, without React: the marks a person puts on days and classes, the days the
 * projection covers, and what those marks do to each course. app/forecast/page.tsx holds the
 * state and draws it; the marks are kept on this device (loadSaved / saveMarks).
 */
import { emptyPlan, type ComponentKey, type SandboxPlan } from '@/lib/math';
import { localDayKey, slotKeyOf } from '@/lib/insights';
import { holidayOn, type Holiday } from '@/lib/prefs';
import type { TimetablePeriod } from '@/lib/erp/parsers';

export type DayMark = 'absent' | 'holiday';
/** One class: present, absent, or not taken (counted for neither side, like a holiday). */
export type ClassMark = 'present' | 'absent' | 'off';

/** One class of a day, as the day's panel marks it: its course and period. */
export const slotOf = (p: TimetablePeriod) => slotKeyOf(p.subjectCode, p.period);

export type ClassMarks = Record<string, Record<string, Exclude<ClassMark, 'present'>>>;
export interface Saved {
  marks: Record<string, DayMark>;
  byClass: ClassMarks;
  /** The day a bunk plan's window ran to (YYYY-MM-DD). */
  horizon: string | null;
}
/** The marks this device keeps between visits, one entry per account (components/store.tsx clears them). */
export const FORECAST_SAVE_PREFIX = 'attenly:forecast:';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** An account's saved marks, without days already behind (`today`, YYYY-MM-DD) or anything malformed. */
export function loadSaved(key: string | null, today: string): Saved {
  const empty: Saved = { marks: {}, byClass: {}, horizon: null };
  if (!key) return empty;
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Record<keyof Saved, unknown>> | null;
    if (!raw || typeof raw !== 'object') return empty;
    const ahead = (k: string) => DATE_RE.test(k) && k >= today;
    const marks: Record<string, DayMark> = {};
    for (const [k, v] of Object.entries((raw.marks as object) ?? {})) if (ahead(k) && (v === 'absent' || v === 'holiday')) marks[k] = v;
    const byClass: ClassMarks = {};
    for (const [k, slots] of Object.entries((raw.byClass as object) ?? {})) {
      if (!ahead(k) || !slots || typeof slots !== 'object') continue;
      const own = Object.fromEntries(Object.entries(slots).filter(([, v]) => v === 'absent' || v === 'off')) as ClassMarks[string];
      if (Object.keys(own).length > 0) byClass[k] = own;
    }
    const horizon = typeof raw.horizon === 'string' && ahead(raw.horizon) ? raw.horizon : null;
    return { marks, byClass, horizon };
  } catch {
    return empty;
  }
}

/** Keeps an account's marks on this device, or drops the entry when there are none. */
export function saveMarks(key: string, saved: Saved) {
  try {
    const empty = Object.keys(saved.marks).length === 0 && Object.keys(saved.byClass).length === 0 && !saved.horizon;
    if (empty) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(saved satisfies Saved));
  } catch {
    /* storage full or blocked: the marks last until the page is left */
  }
}

/** A copy of `rec` without `key` (the same object when it has none). */
export function without<T>(rec: Record<string, T>, key: string): Record<string, T> {
  if (!(key in rec)) return rec;
  const next = { ...rec };
  delete next[key];
  return next;
}

export interface WindowDay {
  date: Date;
  key: string;
  state: DayMark | 'present';
  sunday: boolean;
  saved: Holiday | null;
  fixed: boolean;
}

/**
 * Every day the projection covers: `from` through `to`. Sundays (when the timetable has no
 * classes on them) and the holidays saved on the Holidays tab are fixed holidays; any other
 * day is as marked, present when unmarked.
 */
export function windowDays({
  from,
  to,
  marks,
  holidays,
  sundayOff,
}: {
  from: Date;
  to: Date;
  marks: Record<string, DayMark>;
  holidays: Holiday[];
  sundayOff: boolean;
}): WindowDay[] {
  const out: WindowDay[] = [];
  if (Number.isNaN(to.getTime())) return out;
  for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) {
    const date = new Date(d);
    const key = localDayKey(date);
    const sunday = date.getDay() === 0 && sundayOff;
    const saved = holidayOn(holidays, key);
    const fixed = sunday || !!saved;
    out.push({ date, key, sunday, saved, fixed, state: fixed ? 'holiday' : (marks[key] ?? 'present') });
  }
  return out;
}

/** One class of a marked day: absent with the day, not taken on a holiday, else as picked. */
export function markOf(byClass: ClassMarks, key: string, state: DayMark | 'present', p: TimetablePeriod): ClassMark {
  return state === 'absent' ? 'absent' : state === 'holiday' ? 'off' : (byClass[key]?.[slotOf(p)] ?? 'present');
}

/**
 * What the window would do to each course: a present day adds an attended class per
 * scheduled period, an absent day a missed one, and a holiday (or Sunday) counts for
 * neither; a class marked not taken counts for neither side.
 */
export function projectPlans(days: WindowDay[], periodsOn: (date: Date) => TimetablePeriod[], byClass: ClassMarks): Map<string, SandboxPlan> {
  const m = new Map<string, SandboxPlan>();
  for (const day of days) {
    if (day.state === 'holiday') continue;
    const own = day.state === 'present' ? byClass[day.key] : undefined;
    for (const p of periodsOn(day.date)) {
      const mark = day.state === 'absent' ? 'absent' : (own?.[slotOf(p)] ?? 'present');
      // A class not taken counts for neither side.
      if (mark === 'off') continue;
      const plan = m.get(p.subjectCode) ?? emptyPlan();
      const k: ComponentKey = p.type ?? 'L';
      if (mark === 'present') plan[k].attend += 1;
      else plan[k].skip += 1;
      m.set(p.subjectCode, plan);
    }
  }
  return m;
}

/**
 * One day's classes as picked in its panel. Every class absent is an absent day, none taken
 * a holiday, all attended a plain day (`whole` null, nothing `own`); only a mix is kept class
 * by class in `own`.
 */
export function dayPicks(
  list: TimetablePeriod[],
  pick: (p: TimetablePeriod) => ClassMark,
): { whole: DayMark | null; own: Record<string, Exclude<ClassMark, 'present'>> } {
  const picks = list.map((p) => [slotOf(p), pick(p)] as const);
  const every = (v: ClassMark) => picks.length > 0 && picks.every(([, m]) => m === v);
  const whole = every('absent') ? 'absent' : every('off') ? 'holiday' : null;
  const own = Object.fromEntries(picks.filter(([, m]) => m !== 'present')) as Record<string, Exclude<ClassMark, 'present'>>;
  return { whole, own };
}
