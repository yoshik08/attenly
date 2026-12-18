/**
 * The trimester (PBL) B.Tech programmes, from KL's programme-structure sites
 * (https://y25btech.klef.in/, https://y26btech.klef.in/). Each site embeds its whole
 * curriculum as one `APP_DATA` object: for every branch, every PBL course with the
 * trimester it is taught in (T01–T12, and the summer terms 1S–3S), and a twelve-week
 * plan for each course.
 *
 * The sites carry no dates and no class times. What they settle is which trimester a
 * student's ERP courses belong to, so Attenly can tell a trimester student apart from a
 * semester one, follow them from one trimester to the next without being told, and know
 * that a trimester teaches for `weeks` weeks. They also give every course's credits, which
 * the ERP's grade list prints as 0 for a course failed (lib/gpa.ts creditFailedCourses).
 *
 * Pure: the server reads the sites (lib/klef.ts); this file parses and matches.
 */
import type { Holiday } from './prefs';
import { termIsRunning } from './terms';

/** A PBL (trimester) course code: the batch, a department, digits, and the trailing "E". */
const PBL_CODE = /^(\d{2})[A-Z&]{2,6}\d{3,5}E$/;
/** A course the structures credit: a PBL one ('25CS2104E') or a regular one ('25MT1002'), not an elective slot ('VAC-1'). */
const COURSE_CODE = /^(\d{2})[A-Z&]{2,6}\d{3,5}E?$/;
/** The structure's term tags. */
const TERM_TAG = /^(?:T(0[1-9]|1[0-2])|([123])S)$/;
/** When a site's plans can't be read, the length every PBL course plan has had. */
export const DEFAULT_WEEKS = 12;

/** One batch's structure, cut down to what Attenly uses. */
export interface ProgramMap {
  /** Two digits: '25' is the Y25 (2025–2029) batch. */
  batch: string;
  /** The page it was read from. */
  url: string;
  /** ISO time it was read. */
  fetchedAt: string;
  /** Teaching weeks in a trimester, from the course plans (week 1 to week N). */
  weeks: number;
  /** branch → PBL course code → the term tags it is taught in ('T05', '2S'). */
  branches: Record<string, Record<string, string[]>>;
  /**
   * Course code → credits, from every branch's PBL and regular lists. A code two lists
   * credit differently is left out. Absent from copies stored before credits were read.
   */
  credits?: Record<string, number>;
}

/** What Attenly knows about a student's programme, from their ERP course codes. */
export interface ProgramInfo {
  /** Two digits: '25' for the Y25 batch (2025–2029). */
  batch: string;
  /** Only the trimester (PBL) mode is recognised; anyone else has no ProgramInfo. */
  mode: 'pbl';
  /** The branch whose structure matched the courses best ('CSE'); null without the structure. */
  branch: string | null;
  /** The structure's tag for the term the courses are in: 'T05', or a summer term '2S'. */
  term: string | null;
  /** 1–12 for a regular trimester; null for a summer term or when unknown. */
  trimester: number | null;
  /** Teaching weeks in a trimester. */
  weeks: number;
  /** The programme-structure page the match came from; null when only the codes were read. */
  source: string | null;
}

/* ------------------------------------------------------------------ */
/* Reading a site                                                      */
/* ------------------------------------------------------------------ */

/** The JSON object literal that starts at `from` (a '{'), with strings skipped; null if it never closes. */
function objectAt(text: string, from: number): string | null {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (ch === 92 /* \ */) i++;
      else if (ch === 34 /* " */) inString = false;
      continue;
    }
    if (ch === 34) inString = true;
    else if (ch === 123 /* { */) depth++;
    else if (ch === 125 /* } */) {
      depth--;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  return null;
}

/** Teaching weeks from the course plans: the last week number they reach (8–16), else DEFAULT_WEEKS. */
function planWeeks(json: string): number {
  let max = 0;
  for (const m of json.matchAll(/"week"\s*:\s*(\d{1,2})\b/g)) max = Math.max(max, Number(m[1]));
  return max >= 8 && max <= 16 ? max : DEFAULT_WEEKS;
}

/**
 * A programme-structure page as a ProgramMap; null when it has no readable APP_DATA or no
 * PBL course in it. Anything malformed inside is skipped, never thrown.
 */
export function parseProgramPage(html: string, batch: string, url: string, now = new Date()): ProgramMap | null {
  const at = html.search(/\bAPP_DATA\s*=\s*\{/);
  if (at < 0) return null;
  const json = objectAt(html, html.indexOf('{', at));
  if (!json) return null;
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  const programs = (data as { programs?: unknown } | null)?.programs;
  if (!programs || typeof programs !== 'object') return null;
  const branches: ProgramMap['branches'] = {};
  const credits: Record<string, number> = {};
  const unsure = new Set<string>();
  let courses = 0;
  for (const [branch, program] of Object.entries(programs as Record<string, unknown>)) {
    for (const key of ['pbl_courses', 'regular_courses']) {
      const all = (program as Record<string, unknown> | null)?.[key];
      if (!Array.isArray(all)) continue;
      for (const c of all) {
        const code = typeof c?.code === 'string' ? c.code.trim().toUpperCase() : '';
        const cr = c?.cr;
        if (!COURSE_CODE.test(code) || typeof cr !== 'number' || !Number.isFinite(cr) || cr < 0 || cr > 40) continue;
        if (code in credits && credits[code] !== cr) unsure.add(code);
        else credits[code] = cr;
      }
    }
    const list = (program as { pbl_courses?: unknown } | null)?.pbl_courses;
    if (!Array.isArray(list)) continue;
    const codes: Record<string, string[]> = {};
    for (const c of list) {
      const code = typeof c?.code === 'string' ? c.code.trim().toUpperCase() : '';
      const term = typeof c?.term === 'string' ? c.term.trim().toUpperCase() : '';
      if (!PBL_CODE.test(code) || !TERM_TAG.test(term)) continue;
      const terms = (codes[code] ??= []);
      if (!terms.includes(term)) terms.push(term);
      courses++;
    }
    if (Object.keys(codes).length > 0) branches[branch.slice(0, 16)] = codes;
  }
  if (courses === 0) return null;
  for (const code of unsure) delete credits[code];
  return { batch, url, fetchedAt: now.toISOString(), weeks: planWeeks(json), branches, credits };
}

/* ------------------------------------------------------------------ */
/* Matching a student's courses                                        */
/* ------------------------------------------------------------------ */

/** The batch ('25') a course code belongs to, by its first two digits; null for anything that isn't a course code. */
export function courseBatch(code: string): string | null {
  return COURSE_CODE.exec(code.trim().toUpperCase())?.[1] ?? null;
}

/** The credits the batch structures give these course codes, each looked up in its own batch's; codes they don't list are left out. */
export function structureCredits(codes: readonly string[], maps: Readonly<Record<string, ProgramMap | null | undefined>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    const batch = courseBatch(code);
    const cr = batch ? maps[batch]?.credits?.[code] : undefined;
    if (typeof cr === 'number') out[code] = cr;
  }
  return out;
}

/** A term tag in teaching order: T05 → 5, and a summer term after its year's third trimester (2S → 6.5). */
export function termRank(tag: string): number | null {
  const m = TERM_TAG.exec(tag);
  if (!m) return null;
  return m[1] ? Number(m[1]) : Number(m[2]) * 3 + 0.5;
}

/** The batch ('25') of the trimester courses among these codes, when they are most of them. */
export function pblBatch(codes: readonly string[]): string | null {
  const clean = codes.map((c) => c.trim().toUpperCase()).filter(Boolean);
  const tally = new Map<string, number>();
  let pbl = 0;
  for (const c of clean) {
    const m = PBL_CODE.exec(c);
    if (!m) continue;
    pbl++;
    tally.set(m[1], (tally.get(m[1]) ?? 0) + 1);
  }
  // A semester student can take the odd PBL elective; a trimester student's term is PBL courses.
  if (pbl === 0 || pbl * 2 < clean.length) return null;
  return [...tally.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0][0];
}

/**
 * The programme of a term's courses: null for anyone not in a trimester batch. With the
 * batch's structure, the branch that holds the most of these courses, and the term most of
 * them are taught in (a course a branch teaches in two trimesters counts half for each).
 */
export function detectProgram(codes: readonly string[], maps: Readonly<Record<string, ProgramMap | null | undefined>>): ProgramInfo | null {
  const batch = pblBatch(codes);
  if (!batch) return null;
  const map = maps[batch];
  const bare: ProgramInfo = { batch, mode: 'pbl', branch: null, term: null, trimester: null, weeks: map?.weeks ?? DEFAULT_WEEKS, source: null };
  if (!map) return bare;
  const mine = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter((c) => PBL_CODE.test(c)))];
  let best: { branch: string; matched: number; tally: Map<string, number> } | null = null;
  for (const [branch, table] of Object.entries(map.branches)) {
    const tally = new Map<string, number>();
    let matched = 0;
    for (const code of mine) {
      const terms = table[code];
      if (!terms?.length) continue;
      matched++;
      for (const t of terms) tally.set(t, (tally.get(t) ?? 0) + 1 / terms.length);
    }
    if (matched > 0 && (!best || matched > best.matched)) best = { branch, matched, tally };
  }
  if (!best) return { ...bare, source: map.url };
  // Most courses decide; a tie goes to the later term (a course carried over is the older one).
  const term = [...best.tally.entries()].sort((a, b) => b[1] - a[1] || (termRank(b[0]) ?? 0) - (termRank(a[0]) ?? 0))[0][0];
  const rank = termRank(term);
  return {
    ...bare,
    branch: best.branch,
    term,
    trimester: rank != null && Number.isInteger(rank) ? rank : null,
    source: map.url,
  };
}

/** How far along the programme a term's courses are (termRank of their term); null when unknown. */
export function programRank(codes: readonly string[], maps: Readonly<Record<string, ProgramMap | null | undefined>>): number | null {
  const p = detectProgram(codes, maps);
  return p?.term ? termRank(p.term) : null;
}

/** "Y25 B.Tech PBL" (the batch and mode), for notes that say where a default came from. */
export function programName(p: Pick<ProgramInfo, 'batch'>): string {
  return `Y${p.batch} B.Tech PBL`;
}

/** "Year 2 · Trimester 2 (T05)", "Summer after year 2", or '' when the term isn't known. */
export function programTermLabel(p: ProgramInfo | null | undefined): string {
  if (!p?.term) return '';
  if (p.trimester != null) {
    const year = Math.floor((p.trimester - 1) / 3) + 1;
    const tri = ((p.trimester - 1) % 3) + 1;
    return `Year ${year} · Trimester ${tri} (${p.term})`;
  }
  const summer = /^([123])S$/.exec(p.term);
  return summer ? `Summer term after year ${summer[1]}` : '';
}

/** A stored ProgramInfo as the app reads it; anything malformed is null. */
export function cleanProgram(v: unknown): ProgramInfo | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  if (typeof p.batch !== 'string' || !/^\d{2}$/.test(p.batch) || p.mode !== 'pbl') return null;
  const term = typeof p.term === 'string' && TERM_TAG.test(p.term) ? p.term : null;
  const rank = term ? termRank(term) : null;
  const weeks = typeof p.weeks === 'number' && p.weeks >= 8 && p.weeks <= 16 ? Math.round(p.weeks) : DEFAULT_WEEKS;
  return {
    batch: p.batch,
    mode: 'pbl',
    branch: typeof p.branch === 'string' && p.branch ? p.branch.slice(0, 16) : null,
    term,
    trimester: rank != null && Number.isInteger(rank) ? rank : null,
    weeks,
    source: typeof p.source === 'string' && /^https?:\/\//.test(p.source) ? p.source.slice(0, 200) : null,
  };
}

/* ------------------------------------------------------------------ */
/* Teaching weeks and the end of a trimester                           */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Monday of the week `day` (YYYY-MM-DD) is in. */
function mondayOf(day: string): string {
  const t = utc(day);
  return isoDay(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY_MS);
}
const plusDays = (day: string, n: number) => isoDay(utc(day) + n * DAY_MS);

/** The weeks (by their Monday) that held at least one class, up to `upTo` when given. */
export function teachingWeeks(dates: readonly string[], upTo?: string): Set<string> {
  const weeks = new Set<string>();
  for (const d of dates) {
    if (typeof d !== 'string' || !DAY_RE.test(d) || (upTo && d > upTo)) continue;
    weeks.add(mondayOf(d));
  }
  return weeks;
}

/**
 * A trimester's registers have all `weeks` of its teaching weeks with classes (the last of
 * them may still be running): from then on newer terms are worth asking about.
 */
export function teachingDone(program: ProgramInfo | null | undefined, dates: readonly string[] | null | undefined, today: string): boolean {
  if (!program || program.trimester == null || !dates?.length) return false;
  return teachingWeeks(dates, today).size >= program.weeks;
}

/** The last weekday a timetable has classes on, Monday = 1 … Saturday = 6, Sunday = 7 (6 when it can't tell). */
export function lastTeachingWeekday(days: readonly { day: string; periods: readonly unknown[] }[] | null | undefined): number {
  const order = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let last = 0;
  for (const d of days ?? []) if (d.periods.length > 0) last = Math.max(last, order.indexOf(d.day) + 1);
  return last || 6;
}

/** The weekdays a timetable has classes on, Monday = 1 … Saturday = 6, Sunday = 7 (empty when it has none). */
export function teachingWeekdays(days: readonly { day: string; periods: readonly unknown[] }[] | null | undefined): number[] {
  const order = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const out = new Set<number>();
  for (const d of days ?? []) if (d.periods.length > 0 && order.includes(d.day)) out.add(order.indexOf(d.day) + 1);
  return [...out].sort((a, b) => a - b);
}

export interface TrimesterEnd {
  /** The estimated last instruction day, YYYY-MM-DD. */
  day: string;
  /** Weeks with a class so far. */
  done: number;
  /** Teaching weeks the trimester has. */
  weeks: number;
  /** Every teaching week is behind: `day` is the last class the registers hold. */
  over: boolean;
}

/**
 * When a trimester's teaching should end, from its own registers: a trimester teaches for
 * `program.weeks` weeks (the structure's plans run week 1 to 12), so the weeks that held a
 * class so far are counted and the rest are laid after them. A week whose every teaching
 * day (each weekday the timetable has classes on) is a saved holiday doesn't count. Weeks without classes that nobody saved (sem-in
 * exams, an unannounced break) only show once they are past, so the estimate moves later
 * as the trimester goes on. Null for anyone who isn't in a trimester, a summer term, or a
 * term with no class recorded yet.
 */
export function trimesterEnd(
  program: ProgramInfo | null | undefined,
  dates: readonly string[] | null | undefined,
  today: string,
  opts: { holidays?: readonly Holiday[]; lastWeekday?: number; weekdays?: readonly number[] } = {},
): TrimesterEnd | null {
  if (!program || program.trimester == null || !dates?.length || !DAY_RE.test(today)) return null;
  const weeks = teachingWeeks(dates, today);
  if (weeks.size === 0) return null;
  // Sunday (7) only when the timetable teaches on it.
  const lastWeekday = Math.min(7, Math.max(1, Math.round(opts.lastWeekday ?? 6)));
  const done = weeks.size;
  const thisMonday = mondayOf(today);
  if (done >= program.weeks) {
    // The last teaching week is the one running now: it ends with its last teaching day, not today.
    const thisWeekEnds = plusDays(thisMonday, lastWeekday - 1);
    if (weeks.has(thisMonday) && thisWeekEnds >= today) return { day: thisWeekEnds, done, weeks: program.weeks, over: false };
    let last = '';
    for (const d of dates) if (DAY_RE.test(d) && d <= today && d > last) last = d;
    return { day: last, done, weeks: program.weeks, over: true };
  }
  // The days that would have held classes: the timetable's teaching weekdays, else Monday to the last one.
  const teaching = opts.weekdays?.filter((n) => Number.isInteger(n) && n >= 1 && n <= lastWeekday) ?? [];
  const offsets = teaching.length > 0 ? teaching.map((n) => n - 1) : Array.from({ length: lastWeekday }, (_, i) => i);
  const offAll = (monday: string) => {
    for (const i of offsets) {
      const day = plusDays(monday, i);
      if (!opts.holidays?.some((h) => h.from <= day && day <= h.to)) return false;
    }
    return true;
  };
  // This week is still a teaching week to come if nothing is marked in it yet and its last teaching day is ahead.
  let monday = !weeks.has(thisMonday) && plusDays(thisMonday, lastWeekday - 1) >= today ? thisMonday : plusDays(thisMonday, 7);
  let left = program.weeks - done;
  let end = '';
  for (let guard = 0; left > 0 && guard < 60; guard++, monday = plusDays(monday, 7)) {
    if (offAll(monday)) continue;
    left--;
    end = plusDays(monday, lastWeekday - 1);
  }
  return end ? { day: end, done, weeks: program.weeks, over: false } : null;
}

/** Today's date in India (YYYY-MM-DD), wherever this runs. */
function istDay(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/**
 * Whether the term shown now is still running, so newer terms needn't be asked about: a
 * class in the last few days (lib/terms.ts termIsRunning). A trimester's next term starts
 * days after its last class, so once its teaching weeks are all behind it the newer terms
 * are asked on every sync until one of them starts.
 */
export function hintIsRunning(
  shown: { classes?: readonly { date: string }[] | null; program?: ProgramInfo | null } | null | undefined,
  now = new Date(),
): boolean {
  if (!termIsRunning(shown?.classes, now.getTime())) return false;
  return !teachingDone(shown?.program, shown?.classes?.map((c) => c.date), istDay(now));
}

/** Where the last instruction day in use comes from. */
export interface InstructionEnd {
  /** YYYY-MM-DD, or null: nobody knows it (Forecast then runs to the month's end). */
  day: string | null;
  /** 'saved': picked on Forecast. 'estimate': a trimester's teaching weeks (trimesterEnd). 'none': ask for it. */
  source: 'saved' | 'estimate' | 'none';
  /** The trimester estimate, when there is one (even while a saved day wins). */
  estimate: TrimesterEnd | null;
  /** A saved day that has already passed (last term's), so it no longer counts. */
  expired: string | null;
}

/**
 * The last instruction day the app goes by: the one picked on Forecast while it is still
 * ahead, else a trimester student's estimate, else none (the person is asked to add it).
 * A picked day that has passed belonged to an earlier term and stops counting.
 */
export function instructionEnd(opts: {
  saved: string | null | undefined;
  program: ProgramInfo | null | undefined;
  classDates: readonly string[] | null | undefined;
  today: string;
  holidays?: readonly Holiday[];
  lastWeekday?: number;
  /** The weekdays the timetable has classes on (teachingWeekdays). */
  weekdays?: readonly number[];
}): InstructionEnd {
  const estimate = trimesterEnd(opts.program, opts.classDates, opts.today, { holidays: opts.holidays, lastWeekday: opts.lastWeekday, weekdays: opts.weekdays });
  const saved = opts.saved && DAY_RE.test(opts.saved) ? opts.saved : null;
  if (saved && saved >= opts.today) return { day: saved, source: 'saved', estimate, expired: null };
  const expired = saved && saved < opts.today ? saved : null;
  if (estimate) return { day: estimate.day, source: 'estimate', estimate, expired };
  return { day: null, source: 'none', estimate: null, expired };
}
