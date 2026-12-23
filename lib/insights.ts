/**
 * Pure derivations for the UI: per-course summaries, a course's next class,
 * and what changed since the last look.
 */
import {
  COMPONENT_LABELS,
  COMPONENT_ORDER,
  COMPONENT_PLURAL,
  COMPONENT_SINGULAR,
  STATUS_AT,
  componentBudget,
  countOf,
  courseTcbr,
  effectiveConducted,
  emptyPlan,
  sandboxExact,
  sandboxPct,
  statusOf,
  weightedPct,
  weightedExact,
  type Budget,
  type ComponentKey,
  type Status,
  type SubjectAttendance,
  targetOf,
  type CourseTargets,
  type Target,
  type TcbrSettings,
  type Weights,
} from './math';
import type { TimetableDay, TimetablePeriod } from './erp/parsers';

export interface ComponentSummary {
  k: ComponentKey;
  label: string;
  conducted: number;
  attended: number;
  /** Conducted minus pre-registration classes (what the % uses). */
  effective: number;
  /** Against the course's target. */
  budget: Budget | null;
}

export interface CourseSummary {
  code: string;
  title: string;
  /** The ERP's figure: weighted, rounded up. */
  pct: number | null;
  /** The same figure to two decimals, not rounded (Settings → Exact percentages shows it). */
  exact: number | null;
  /** The figure bands, budgets and verdicts go by: `pct`, or `exact` under Exact percentages. */
  basis: number | null;
  /** The target this course aims at: its own, else the app-wide one. */
  target: Target;
  /** The college's band for this figure (fixed cut-offs). */
  status: Status | null;
  components: ComponentSummary[];
  /** One plain sentence: what to do next for this course. */
  verdict: string;
  /** Lower = needs attention sooner. */
  urgency: number;
}

export interface SummarySettings {
  target: Target;
  /** Courses with a target of their own (course code → percent). */
  courseTargets?: CourseTargets;
  weights: Weights;
  tcbr: TcbrSettings;
  /** Settings → Exact percentages: every band, budget and verdict goes by the two-decimal figure. */
  exactPct?: boolean;
}

/** Short words that stay lower case inside a title. */
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'via', 'with']);
/** Letters that stay capitals when a shouted title is calmed down. */
const ACRONYMS = new Set([
  'AI', 'ML', 'DL', 'NLP', 'IOT', 'IT', 'UI', 'UX', 'OOP', 'OOPS', 'DBMS', 'RDBMS', 'OS', 'CN', 'API', 'APIS', 'AR', 'VR', 'XR',
  'CSE', 'ECE', 'EEE', 'ECM', 'SQL', 'NOSQL', 'GIS', 'AWS', 'GPU', 'CPU', 'DSA', 'HTML', 'CSS', 'JS', 'PHP', 'IDE', 'SDLC',
  'VLSI', 'PCB', 'DSP', 'MEMS', 'CAD', 'CAM', 'R&D', 'KL', 'KLU', 'II', 'III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII',
]);

/** One piece of a word ("DEVELOPMENT", "II", "(IOT)"). */
function titlePart(part: string, first: boolean): string {
  const bare = part.replace(/^[^A-Za-z0-9&+#]+|[^A-Za-z0-9&+#]+$/g, '');
  if (!bare) return part;
  const upper = bare.toUpperCase();
  if (ACRONYMS.has(upper) || /\d/.test(bare) || /[+#]/.test(bare)) return part.replace(bare, upper === 'IOT' ? 'IoT' : upper);
  if (!first && SMALL_WORDS.has(bare.toLowerCase())) return part.toLowerCase();
  return part.toLowerCase().replace(/^([^a-z]*)([a-z])/, (_, pre: string, ch: string) => pre + ch.toUpperCase());
}

/** A word, hyphenated or slashed parts each on their own ("DEVELOPMENT-II" → "Development-II"). */
function titleWord(word: string, first: boolean): string {
  return word
    .split(/([-/])/)
    .map((part, i) => (part === '-' || part === '/' ? part : titlePart(part, first && i === 0)))
    .join('');
}

/**
 * The ERP shouts most course names ("GENERATIVE AI AND AI PLATFORMS"). A title
 * with no lower-case letters is set in title case, keeping acronyms and roman
 * numerals; a title that already has mixed case is left as written.
 */
export function courseTitle(title: string | null | undefined, code: string): string {
  const t = (title || '').split('|')[0].replace(/\s+/g, ' ').trim();
  if (!t || t === code) return code;
  if (/[a-z]/.test(t) || !/[A-Z]{3}/.test(t)) return t;
  return t
    .split(' ')
    .map((w, i) => titleWord(w, i === 0))
    .join(' ');
}

const cleanTitle = courseTitle;

/** "next lecture" / "next 3 lectures". */
function nextOf(n: number, k: ComponentKey): string {
  return n === 1 ? `next ${COMPONENT_SINGULAR[k]}` : `next ${countOf(n, k)}`;
}

/** The single best move toward the target: fewest classes of one type. */
function bestCatchUp(comps: ComponentSummary[], key: 'needed' | 'spare') {
  let best: { k: ComponentKey; n: number } | null = null;
  for (const c of comps) {
    const n = c.budget?.[key] ?? 0;
    if (!Number.isFinite(n) || n <= 0) continue;
    if (!best || n < best.n) best = { k: c.k, n };
  }
  return best;
}

/**
 * The type you can skip most of, and how many. A type whose weight is 0 never moves the
 * figure (its spare is infinite); it only wins when no other type has room.
 */
function bestSpare(comps: ComponentSummary[]) {
  let best: { k: ComponentKey; n: number } | null = null;
  let free: ComponentKey | null = null;
  for (const c of comps) {
    const n = c.budget?.spare ?? 0;
    if (!Number.isFinite(n)) {
      if (c.budget) free ??= c.k;
      continue;
    }
    if (!best || n > best.n) best = { k: c.k, n };
  }
  if ((!best || best.n <= 0) && free) return { k: free, n: Number.POSITIVE_INFINITY };
  return best;
}

/** Classes of one type needed to reach `line`, fewest first (null when none gets there). */
function catchUpTo(subj: SubjectAttendance, weights: Weights, line: number, comps: ComponentSummary[], tcbr: ReturnType<typeof courseTcbr>, exact = false) {
  let best: { k: ComponentKey; n: number } | null = null;
  for (const c of comps) {
    if (!c.budget) continue;
    const n = componentBudget(subj, weights, line, c.k, tcbr, exact)?.needed ?? 0;
    if (!Number.isFinite(n) || n <= 0) continue;
    if (!best || n < best.n) best = { k: c.k, n };
  }
  return best;
}

export function summarize(subj: SubjectAttendance, settings: SummarySettings, timetable: TimetableDay[] = []): CourseSummary {
  const { weights } = settings;
  const target = targetOf(settings, subj.code);
  const tcbr = courseTcbr(subj.code, settings.tcbr);
  const rounded = weightedPct(subj, weights, tcbr);
  const exact = weightedExact(subj, weights, tcbr);
  // The figure every call goes by: the ERP's rounded-up one, or under Exact percentages the
  // two-decimal one, so a course showing 84.21 is never called safe against 85.
  const strict = settings.exactPct === true;
  const pct = strict ? exact : rounded;
  const status = statusOf(pct);
  const scheduledTypes = new Set<ComponentKey>();
  for (const day of timetable) {
    for (const p of day.periods) {
      if (p.subjectCode === subj.code && p.type != null) scheduledTypes.add(p.type);
    }
  }
  const components: ComponentSummary[] = [];
  for (const k of COMPONENT_ORDER) {
    const c = subj.components[k];
    const recorded = c != null && c.conducted > 0;
    if (!recorded && !scheduledTypes.has(k)) continue;
    // Scheduled types can be planned before their first register entry.
    components.push({
      k,
      label: COMPONENT_LABELS[k],
      conducted: recorded ? c.conducted : 0,
      attended: recorded ? c.attended : 0,
      effective: recorded ? effectiveConducted(subj, k, tcbr) : 0,
      budget: recorded ? componentBudget(subj, weights, target, k, tcbr, strict) : null,
    });
  }

  // Room to skip weighs every type the course has, a scheduled one with nothing on the register
  // yet included: skipping its first class may still keep the target (skipCall says so), so the
  // verdict never claims that skipping any class drops the course under it. The cards still
  // show no budget for such a type until its first class is recorded, and the catch-up advice
  // goes by the recorded types as before.
  const callable: ComponentSummary[] = components.map((c) =>
    c.budget || c.conducted > 0 ? c : { ...c, budget: componentBudget(subj, weights, target, c.k, tcbr, strict, true) },
  );

  let verdict: string;
  let urgency: number;
  if (pct == null || status == null) {
    verdict = 'No classes counted yet.';
    urgency = 1000;
  } else if (pct >= target) {
    // The ERP's figure is rounded up, so sitting exactly on the line can still leave room to skip.
    const spare = bestSpare(callable);
    if (spare && spare.n > 0) {
      verdict = Number.isFinite(spare.n)
        ? `${countOf(spare.n, spare.k)} to spare.`
        : `Skipping ${COMPONENT_PLURAL[spare.k]} doesn’t move this figure.`;
      urgency = 400 + (100 - pct) * 2;
    } else if (pct === target) {
      verdict = `Right on the ${target}% line. Skipping any class drops you below it.`;
      urgency = 300;
    } else {
      verdict = `Holding ${target}%: there is no room to skip a class yet.`;
      urgency = 320;
    }
  } else {
    // Below the condonation line the message names the band, not the target, and counts
    // the classes to get back to it: the count to a target above it is far longer. A target
    // at or under the band (any from 50 can be set) is the nearer line, so it stays the one named,
    // agreeing with the card's own "attend N".
    const line = pct < STATUS_AT.condonation && target > STATUS_AT.condonation ? STATUS_AT.condonation : target;
    const up = line === target ? bestCatchUp(components, 'needed') : catchUpTo(subj, weights, line, components, tcbr, strict);
    if (up) {
      verdict =
        line === target
          ? `Attend the ${nextOf(up.n, up.k)} to reach ${target}%.`
          : `Attend the ${nextOf(up.n, up.k)} to climb back to ${line}%.`;
    } else {
      verdict = line === target ? `${target}% is out of reach this term.` : `${line}% is out of reach this term; every class still counts.`;
    }
    urgency = pct < 75 ? 100 - (75 - pct) : 200 - (target - pct);
  }

  return {
    code: subj.code,
    title: cleanTitle(subj.title, subj.code),
    target,
    pct: rounded,
    exact,
    basis: pct,
    status,
    components,
    verdict,
    urgency,
  };
}

/* ------------------------------------------------------------------ */
/* The timetable: days, periods and the next class                     */
/* ------------------------------------------------------------------ */

export const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * "9:50" → 590. KLU prints afternoon periods on a 12-hour clock without a leading zero
 * (1:00 = 13:00). Times Attenly stores are 24-hour with two digits ("06:30", lib/timings.ts):
 * a leading zero means the morning.
 */
export function minutesOf(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  if (h >= 1 && h <= 6 && m[1].length === 1) h += 12;
  return h * 60 + min;
}

export function periodOrder(p: TimetablePeriod): number {
  const n = parseInt(p.period.replace(/\D/g, ''), 10);
  return Number.isNaN(n) ? 999 : n;
}

/**
 * A period's start as the timetable has it: the ERP's printed time, or the one class
 * timings filled in (lib/timings.ts applyTimings). '' when nothing knows it: the app then
 * shows the period by number and never guesses a time.
 */
export function startOf(p: TimetablePeriod): string {
  return p.start?.trim() ?? '';
}

/** A period's end, like startOf ('' when unknown). */
export function endOf(p: TimetablePeriod): string {
  return p.end?.trim() ?? '';
}

/**
 * Whether period `b` carries straight on from `a` (the next period number of one class):
 * both timed with no gap between them (a lunch break in between makes two classes, not
 * one that covers the break), or both untimed. A timed period never runs on from an
 * untimed one, which would leave the class without a start or an end.
 */
export function runsOn(a: TimetablePeriod, b: TimetablePeriod): boolean {
  const aEnd = minutesOf(endOf(a));
  const bStart = minutesOf(startOf(b));
  const aTimed = minutesOf(startOf(a)) != null && aEnd != null;
  const bTimed = bStart != null && minutesOf(endOf(b)) != null;
  if (aTimed !== bTimed) return false;
  return !aTimed || aEnd === bStart;
}

export function sortPeriods(periods: TimetablePeriod[]): TimetablePeriod[] {
  return [...periods].sort(
    (a, b) => periodOrder(a) - periodOrder(b) || (minutesOf(a.start) ?? 0) - (minutesOf(b.start) ?? 0),
  );
}

export interface NextClass {
  period: TimetablePeriod;
  day: string;
  /** 0 = today, 1 = tomorrow, … */
  inDays: number;
  /** The room shown is a temporary room change, not the timetable's. */
  moved?: boolean;
}

/** A day with no classes whatever the timetable says (a saved holiday). */
export type DayOff = (date: Date) => boolean;

/** How far ahead the next class is looked for when holidays are in the way: past a long break. */
const MAX_LOOKAHEAD = 140;

/**
 * Today's classes the registers already hold, as the class timings fallback reads them:
 * a period with no time to go by is behind once its own or a later period's attendance is in.
 */
export interface Marked {
  /** The highest period number recorded today; 0 when nothing is yet. */
  latest: number;
  /**
   * Today's periods the registers already hold, by course (slotKeyOf). They are in the
   * counts already, so a timed one is behind whatever its time says.
   */
  slots?: ReadonlySet<string>;
}

/** What the registers show for the local day of `now` (records dated YYYY-MM-DD). */
export function markedOn(classes: readonly { date: string; period: string; code?: string }[] | null | undefined, now: Date): Marked {
  const day = localDayKey(now);
  let latest = 0;
  const slots = new Set<string>();
  for (const c of classes ?? []) {
    if (c.date !== day) continue;
    const n = parseInt(String(c.period).replace(/\D/g, ''), 10);
    if (Number.isFinite(n)) latest = Math.max(latest, n);
    if (c.code && c.period) slots.add(slotKeyOf(c.code, c.period));
  }
  return { latest, slots };
}

/** A period with no time at all counts as still ahead today until this time, if no attendance passes it first. */
export const UNTIMED_DAY_ENDS = 17 * 60;

/**
 * Whether one of today's periods is still ahead. One the registers already hold today is
 * not (it is counted already). A timed period: its start is later than now. A period nobody gave a time: no attendance is marked yet for it or for any later
 * period today, and the day isn't over (UNTIMED_DAY_ENDS). Each marked class moves it on.
 */
export function aheadToday(p: TimetablePeriod, nowMin: number, marked?: Marked): boolean {
  // Already on the register: counted, so never "next" (its time may still be ahead).
  if (marked?.slots?.has(slotKeyOf(p.subjectCode, p.period))) return false;
  const start = minutesOf(startOf(p));
  if (start != null) return start > nowMin;
  if (nowMin >= UNTIMED_DAY_ENDS) return false;
  return periodOrder(p) > (marked?.latest ?? 0);
}

/**
 * The next scheduled class of a course, from `now`. Today's classes count while they are
 * still ahead (aheadToday: by their time, or for a period without one, by the attendance
 * `marked` today). Days `off` says are holidays are skipped.
 */
export function nextClassOf(code: string, timetable: TimetableDay[], now = new Date(), off?: DayOff, marked?: Marked): NextClass | null {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // Through the same weekday next week: a course that meets once a week, today, is next seen then.
  // A holiday on its day pushes it a week further (a semester break, several), so with holidays
  // the search runs on until the course is found; a course on no day of the timetable never is.
  if (!timetable.some((d) => d.periods.some((p) => p.subjectCode === code))) return null;
  const horizon = off ? MAX_LOOKAHEAD : 7;
  for (let offset = 0; offset <= horizon; offset++) {
    if (off?.(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset))) continue;
    const day = WEEK[(now.getDay() + offset) % 7];
    const periods = sortPeriods(timetable.find((d) => d.day === day)?.periods ?? []).filter((p) => p.subjectCode === code);
    for (const p of periods) {
      if (offset === 0 && !aheadToday(p, nowMin, marked)) continue;
      return { period: p, day, inDays: offset };
    }
  }
  return null;
}

/** Reads after "Next class": "today at 2:30 pm", "tomorrow at 9:50 am", "on Fri, period 3". */
export function whenLabel(n: NextClass): string {
  const day =
    n.inDays === 0
      ? 'today'
      : n.inDays === 1
        ? 'tomorrow'
        : n.inDays > 7
          ? `on ${n.day}, in ${n.inDays} days`
          : n.inDays === 7
            ? `on ${n.day} next week`
            : `on ${n.day}`;
  const start = startOf(n.period);
  return start ? `${day} at ${clockOf(start)}` : `${day}, ${n.period.period.replace(/^P/, 'period ')}`;
}

/** "9:50" → "9:50 am", "1:40" → "1:40 pm". KLU prints afternoons on a 12-hour clock without am/pm. */
export function clockOf(hhmm: string | null | undefined): string {
  if (!hhmm) return '';
  const m = minutesOf(hhmm);
  if (m == null) return hhmm;
  const h24 = Math.floor(m / 60) % 24;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m % 60).padStart(2, '0')} ${h24 < 12 ? 'am' : 'pm'}`;
}

/** The first day (from today) that still has classes ahead, with those classes in order. */
export interface Agenda {
  /** 0 = today, 1 = tomorrow, … */
  inDays: number;
  day: string;
  date: Date;
  periods: TimetablePeriod[];
}

/**
 * The first day with classes still ahead: today's that are (aheadToday), else the next
 * day's. Days `off` says are holidays are skipped.
 */
export function agendaOf(timetable: TimetableDay[], now = new Date(), off?: DayOff, marked?: Marked): Agenda | null {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // Through the same weekday next week, for a timetable whose only day of classes is today;
  // past any holidays in the way.
  if (!timetable.some((d) => d.periods.length > 0)) return null;
  const horizon = off ? MAX_LOOKAHEAD : 7;
  for (let offset = 0; offset <= horizon; offset++) {
    if (off?.(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset))) continue;
    const day = WEEK[(now.getDay() + offset) % 7];
    let periods = sortPeriods(timetable.find((d) => d.day === day)?.periods ?? []);
    if (offset === 0) periods = periods.filter((p) => aheadToday(p, nowMin, marked));
    if (periods.length > 0) {
      return { inDays: offset, day, date: new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset), periods };
    }
  }
  return null;
}

/** What missing one class of a course would do, with every other class attended. */
export interface SkipCall {
  now: number | null;
  /** The course's figure if this class is missed. */
  after: number | null;
  /** Missing it keeps the course at or above the target. */
  skippable: boolean;
  /** Under the target already: classes of this type to attend in a row to reach it (Infinity: out of reach). */
  needed: number | null;
  /** The target the call is made against (the course's own, else the app-wide one). */
  target: Target;
  /** now and after to two decimals, not rounded (Settings → Exact percentages prints these). */
  exactNow: number | null;
  exactAfter: number | null;
}

/**
 * `sameDay`: the course's other classes that day, by type. They count as attended, so the
 * call is where the course stands at the end of the day with only this class missed.
 */
export function skipCall(subj: SubjectAttendance, settings: SummarySettings, k: ComponentKey, sameDay?: Partial<Record<ComponentKey, number>>): SkipCall {
  const tcbr = courseTcbr(subj.code, settings.tcbr);
  // Under Exact percentages the call goes by the two-decimal figure, as the bands do.
  const strict = settings.exactPct === true;
  const now = (strict ? weightedExact : weightedPct)(subj, settings.weights, tcbr);
  const plan = emptyPlan();
  for (const x of COMPONENT_ORDER) plan[x].attend = Math.max(0, Math.floor(sameDay?.[x] ?? 0));
  plan[k].skip = 1;
  const after = (strict ? sandboxExact : sandboxPct)(subj, settings.weights, plan, tcbr);
  const target = targetOf(settings, subj.code);
  const skippable = after != null && after >= target;
  let needed: number | null = null;
  if (now != null && now < target) {
    needed = componentBudget(subj, settings.weights, target, k, tcbr, strict)?.needed ?? null;
  }
  return {
    now,
    after,
    skippable,
    needed,
    target,
    exactNow: weightedExact(subj, settings.weights, tcbr),
    exactAfter: sandboxExact(subj, settings.weights, plan, tcbr),
  };
}

/* ------------------------------------------------------------------ */
/* Today's periods the register already has                            */
/* ------------------------------------------------------------------ */

/** "2026-11-24" for a local date, the way ClassRecord dates read. */
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * A period as its bare number: "P5", "5" and the register's zero-padded "05" are all "5".
 * '' when it has no digits.
 */
export function periodNumber(period: string): string {
  return String(period).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
}

/** One period of one course, as a key: "25CS2205E|5" (period numbers only, "P5", "5" and "05" agree). */
export function slotKeyOf(code: string, period: string): string {
  return `${code}|${periodNumber(period)}`;
}

/**
 * The periods of `day` (YYYY-MM-DD) the course registers have already recorded. They are
 * in the attendance counts already, so anything that projects forward (Plan the day,
 * Forecast) leaves them out instead of counting them twice.
 */
export function recordedOn(classes: readonly { date: string; code: string; period: string }[] | null | undefined, day: string): Set<string> {
  const out = new Set<string>();
  for (const c of classes ?? []) if (c.date === day && c.period) out.add(slotKeyOf(c.code, c.period));
  return out;
}

/* ------------------------------------------------------------------ */
/* What changed since the last look                                    */
/* ------------------------------------------------------------------ */

/** code -> component -> [attended, conducted] */
export type SeenCounts = Record<string, Partial<Record<ComponentKey, [number, number]>>>;

export function countsOf(subjects: SubjectAttendance[]): SeenCounts {
  const out: SeenCounts = {};
  for (const s of subjects) {
    const row: Partial<Record<ComponentKey, [number, number]>> = {};
    for (const k of COMPONENT_ORDER) {
      const c = s.components[k];
      if (c && c.conducted > 0) row[k] = [c.attended, c.conducted];
    }
    out[s.code] = row;
  }
  return out;
}

export interface CourseDelta {
  k: ComponentKey;
  attended: number;
  missed: number;
}

/** Classes added since `seen` for one course (empty when nothing changed or nothing was seen). */
export function deltaOf(subj: SubjectAttendance, seen: SeenCounts | null): CourseDelta[] {
  const before = seen?.[subj.code];
  if (!seen || !before) return [];
  const out: CourseDelta[] = [];
  for (const k of COMPONENT_ORDER) {
    const c = subj.components[k];
    if (!c) continue;
    const [att0, cond0] = before[k] ?? [0, 0];
    const dCond = c.conducted - cond0;
    const dAtt = c.attended - att0;
    if (dCond <= 0 && dAtt <= 0) continue;
    out.push({ k, attended: Math.max(0, dAtt), missed: Math.max(0, dCond - Math.max(0, dAtt)) });
  }
  return out;
}

