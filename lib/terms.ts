/** Position of a semester inside its academic year: odd (Jul–Dec), even (Jan–Jun), then summer. */
export function semesterRank(semester: string): number {
  const s = semester.replace(/\s+/g, ' ').trim().toLowerCase();
  if (/odd|\b1\b|\bi\b|first/.test(s)) return 1;
  if (/even|\b2\b|\bii\b|second/.test(s)) return 2;
  if (/summer|supple/.test(s)) return 3;
  return 4;
}

/** Oldest first. */
export function compareTerms(a: { academicYear: string; semester: string }, b: { academicYear: string; semester: string }): number {
  return (
    a.academicYear.localeCompare(b.academicYear) ||
    semesterRank(a.semester) - semesterRank(b.semester) ||
    a.semester.localeCompare(b.semester)
  );
}

export interface TermOption {
  id: string;
  label: string;
}

export interface TermOptions {
  years: TermOption[];
  semesters: TermOption[];
}

/** A year and semester as the ERP's forms take them. */
export interface TermIds {
  academicyear: string;
  semesterid: string;
}

const TERM_ID = /^[A-Za-z0-9 _-]{1,32}$/;

/**
 * `value` when it is a well-formed year and semester (ERP ids), else null. Checks a term a
 * browser sends: the semester picked in Settings, cloud or local.
 */
export function termIdsOf(value: unknown): TermIds | null {
  const t = value as { academicyear?: unknown; semesterid?: unknown } | null;
  if (!t || typeof t.academicyear !== 'string' || typeof t.semesterid !== 'string') return null;
  if (!TERM_ID.test(t.academicyear) || !TERM_ID.test(t.semesterid)) return null;
  return { academicyear: t.academicyear, semesterid: t.semesterid };
}

/** A term as the ERP's forms take it: ids for the year and semester, plus readable labels. */
export interface Term {
  academicyear: string;
  semesterid: string;
  semester: string;
  yearLabel?: string;
}

/** "2026-2027" (or "2026-27") → 2026; null when the label isn't a year range. */
export function yearStart(label: string): number | null {
  const m = /(20\d{2})\s*[-–/]\s*(?:20)?\d{2}/.exec(label) ?? /^\s*(20\d{2})\s*$/.exec(label);
  return m ? Number(m[1]) : null;
}

/** Academic years, newest first. The ERP's option values are internal ids ("30"), so order by the label's year. */
export function yearsNewestFirst(years: TermOption[]): TermOption[] {
  return years
    .map((y, i) => ({ y, i, start: yearStart(y.label) ?? yearStart(y.id) }))
    .sort((a, b) => {
      if (a.start != null && b.start != null && a.start !== b.start) return b.start - a.start;
      if (a.start != null && b.start == null) return -1;
      if (a.start == null && b.start != null) return 1;
      const na = Number(a.y.id);
      const nb = Number(b.y.id);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
      return a.i - b.i;
    })
    .map((x) => x.y);
}

/** Within a year, the latest semester first: even, then odd, then anything else (summer, supplementary). */
function semesterTryOrder(label: string): number {
  const r = semesterRank(label);
  return r === 2 ? 0 : r === 1 ? 1 : r === 3 ? 2 : 3;
}

/**
 * Terms to try when nobody picked one, newest first: the two most recent
 * academic years and, within each, even → odd → the rest. The sync takes the
 * first that has courses on the ERP.
 */
export function termCandidates(options: TermOptions, maxYears = 2): Term[] {
  const sems = [...options.semesters].sort((a, b) => semesterTryOrder(a.label) - semesterTryOrder(b.label));
  return yearsNewestFirst(options.years)
    .slice(0, maxYears)
    .flatMap((y) => sems.map((s) => ({ academicyear: y.id, semesterid: s.id, semester: s.label, yearLabel: y.label })));
}

/** A chosen year/semester (ids) with its labels filled in from the ERP's options. */
export function termFromIds(ids: { academicyear: string; semesterid: string }, options?: TermOptions | null): Term {
  const year = options?.years.find((y) => y.id === ids.academicyear);
  const sem = options?.semesters.find((s) => s.id === ids.semesterid);
  return {
    academicyear: ids.academicyear,
    semesterid: ids.semesterid,
    semester: sem?.label ?? ids.semesterid,
    ...(year ? { yearLabel: year.label } : {}),
  };
}

/**
 * Two terms are the same term when the ERP's year and semester ids are: the semester's
 * label ("Odd Sem", "Odd Semester") is only how the ERP words it that day. False when
 * either is missing.
 */
export function sameTermIds(
  a: { academicyear?: string; semesterid?: string } | null | undefined,
  b: { academicyear?: string; semesterid?: string } | null | undefined,
): boolean {
  return Boolean(a && b && a.academicyear === b.academicyear && a.semesterid === b.semesterid);
}

/**
 * A stored or pulled term with its readable labels: one that has its year label is kept as
 * it is; otherwise (older snapshots stored only the ERP's internal year id, "30") the labels
 * come from the ERP's lists, keeping its own semester label when it has one.
 */
export function labelledTerm(term: Term, options: TermOptions | null): Term {
  return term.yearLabel || !options ? term : { ...termFromIds(term, options), semester: term.semester || termFromIds(term, options).semester };
}

/** "Even Sem 2026-2027" — always the readable year, never the ERP's internal id. */
export function termText(term: { academicyear?: string; semester?: string; yearLabel?: string } | null | undefined): string {
  if (!term) return '';
  return [term.semester, term.yearLabel ?? term.academicyear].filter(Boolean).join(' ');
}

/** A term with a class this recent is still running, so no newer term has begun. */
export const RUNNING_DAYS = 10;

/**
 * Whether a term's day-by-day records show it still running: a class within the last
 * RUNNING_DAYS days. Syncs then skip asking the ERP about newer terms.
 */
export function termIsRunning(classes: readonly { date: string }[] | null | undefined, now = Date.now()): boolean {
  if (!classes || classes.length === 0) return false;
  const since = new Date(now - RUNNING_DAYS * 86_400_000);
  // Records are dated YYYY-MM-DD in IST; comparing day strings in UTC+5:30 keeps the edge stable.
  const ist = new Date(since.getTime() + 330 * 60_000);
  const floor = ist.toISOString().slice(0, 10);
  // A class dated after today (a mistyped register entry) is no sign the term is still on.
  const today = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
  return classes.some((c) => c.date >= floor && c.date <= today);
}
