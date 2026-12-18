/**
 * SGPA per semester and CGPA overall, from the ERP's grade list (snapshot.cgpaRows).
 *
 * - A semester is (Reg Academic Year, Reg Sem): never a year alone, never a code prefix.
 *   Each gets its own SGPA = Σ(grade point × credits) / Σ credits over its courses only.
 * - Grade points: the ERP's printed Grade Point when present, else O 10, A+ 9, A 8, B+ 7,
 *   B 6, C 5, P 4, F 0.
 * - 0-credit courses add nothing to either sum (whatever point is printed for them).
 * - F: 0 points, credits still count. The ERP prints an F's credits as 0, so they come
 *   from the batch's programme site and the totals above the ERP's list
 *   (creditFailedCourses). Absent / not yet declared: left out until declared.
 * - A row with no semester counts in no SGPA; it is returned as unclassified.
 * - Rounded to 2 decimals, half up. A semester with no counted credits has no SGPA (null).
 */
import { compareTerms } from './terms';

export interface GradeRow {
  courseCode: string;
  courseName: string;
  grade: string;
  /** The ERP's printed grade point (0 when it printed none). */
  gradePoint: number;
  credits: number;
  academicYear: string;
  semester: string;
}

export const GRADE_POINTS: Record<string, number> = { O: 10, 'A+': 9, A: 8, 'B+': 7, B: 6, C: 5, P: 4, F: 0 };

/** Grades that mean "no result yet" rather than a result. */
const NOT_DECLARED = /^(ab|absent|i|incomplete|w|withheld|r|nr|not declared|-)?$/i;

/** The point a row earns, or null when it has no declared result. */
export function gradePointOf(row: Pick<GradeRow, 'grade' | 'gradePoint'>): number | null {
  const g = row.grade.trim().toUpperCase();
  if (NOT_DECLARED.test(g)) return null;
  if (g === 'F') return 0;
  if (Number.isFinite(row.gradePoint) && row.gradePoint > 0) return row.gradePoint;
  return g in GRADE_POINTS ? GRADE_POINTS[g] : null;
}

/** points / credits to 2 decimals, half up, without float drift (8.125 → 8.13). */
export function roundGpa(points: number, credits: number): number {
  // The ERP prints grade points to two decimals (8.10) and credits come in halves at worst,
  // so points are whole thousandths and ×1000 makes both integers.
  const p = Math.round(points * 1000);
  const c = Math.round(credits * 1000);
  return Math.floor((p * 200 + c) / (2 * c)) / 100;
}

export interface GpaResult {
  /** null when nothing in the set carries credits. */
  gpa: number | null;
  /** Credits that count (declared, non-zero). */
  credits: number;
  points: number;
  /** Courses that count toward the figure. */
  counted: number;
}

/** One set of courses → its GPA. Used per semester (SGPA) and over everything (CGPA). */
export function computeSGPA(rows: GradeRow[]): GpaResult {
  let points = 0;
  let credits = 0;
  let counted = 0;
  for (const r of rows) {
    if (!(r.credits > 0)) continue;
    const gp = gradePointOf(r);
    if (gp == null) continue;
    points += gp * r.credits;
    credits += r.credits;
    counted++;
  }
  return { gpa: credits > 0 ? roundGpa(points, credits) : null, credits, points, counted };
}

export interface SemesterResult extends GpaResult {
  key: string;
  academicYear: string;
  semester: string;
  /** Every row of this semester, 0-credit and undeclared ones included (for display). */
  courses: GradeRow[];
}

/** Every dash the ERP or a copy-paste may put in a year ("2025–2026", "2025‑2026"). */
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;

/**
 * One academic year however it is written: dashes, spaces and case aside, and a two-digit
 * end year spelt out ("2025 – 26" and "2025-2026" are one year; "2025-2027" is not).
 */
export function yearKey(label: string): string {
  const y = label.replace(DASHES, '-').replace(/\s+/g, '').toLowerCase();
  const m = /^(\d{4})-(\d{2})$/.exec(y);
  if (m && (Number(m[1]) + 1) % 100 === Number(m[2])) return `${m[1]}-${Number(m[1]) + 1}`;
  return y;
}

/**
 * One semester however it is written: spaces and case aside, and "Sem" or "Semester" after
 * its name ("Odd Sem", "odd semester", "ODD" are one; "Term 1" stays its own).
 */
export function semesterKey(label: string): string {
  const s = label.replace(DASHES, '-').replace(/\s+/g, ' ').trim().toLowerCase();
  return s.replace(/\s*(sem|semester)\.?$/, '').replace(/\s+/g, '');
}

/** Rows grouped by (academic year, semester), oldest first; rows with no semester or year apart. */
export function groupBySemester(rows: GradeRow[]): { semesters: SemesterResult[]; unclassified: GradeRow[] } {
  // Grouped by the term however the ERP spelt it that time; shown and keyed as first spelt.
  const by = new Map<string, { key: string; academicYear: string; semester: string; courses: GradeRow[] }>();
  const unclassified: GradeRow[] = [];
  for (const r of rows) {
    const academicYear = r.academicYear.trim();
    const semester = r.semester.trim();
    if (!academicYear || !semester) {
      unclassified.push(r);
      continue;
    }
    const id = `${yearKey(academicYear)}::${semesterKey(semester)}`;
    const g = by.get(id) ?? { key: `${academicYear}::${semester}`, academicYear, semester, courses: [] };
    g.courses.push(r);
    by.set(id, g);
  }
  const semesters = [...by.values()].map((g) => ({ ...g, ...computeSGPA(g.courses) }));
  semesters.sort(compareTerms);
  return { semesters, unclassified };
}

/** CGPA over every declared course (unclassified ones too: they are still results). */
export function computeCGPA(rows: GradeRow[]): GpaResult {
  return computeSGPA(rows);
}

/** The totals the ERP prints above its grade list (My CGPA). */
export interface GradeTotals {
  /** "Result Declared Credits": every declared course's credits, an F's included. */
  declaredCredits: number;
  /** "Cumulative": Σ grade point × credits over the same courses. */
  cumulative: number;
}

/** `total` credits shared among `rows` in half credits, the last taking what's left. */
function shareOut<T>(rows: T[], total: number): Map<T, number> {
  const share = Math.floor((total / rows.length) * 2) / 2;
  return new Map(rows.map((r, i) => [r, i === rows.length - 1 ? total - share * (rows.length - 1) : share]));
}

const isF = (r: Pick<GradeRow, 'grade'>) => r.grade.trim().toUpperCase() === 'F';

/**
 * The grade list prints an F with 0 credits (the credits it *earned*), yet the ERP's own
 * CGPA counts that course's credits with 0 points: its "Result Declared Credits" include
 * them (e.g. 535.5 / 65 = 8.24, not 535.5 / 61 = 8.78). Each F printed with 0 credits gets
 * its course's credits back:
 *
 * - `known`: the course's credits from its batch's programme site (y25btech.klef.in, …;
 *   lib/klef.ts creditsReader), for the courses the site lists.
 * - `totals`: the ERP's own totals above the list. When the list is the whole of what they
 *   cover (its points add up to the ERP's Cumulative), the credits they declare that the
 *   list doesn't show are what the Fs are owed, in all. The site's credits say which F is
 *   owed what as long as they agree with that; an F the site doesn't list (a language
 *   course) takes what's left, several of them in half credits. When the site disagrees
 *   with the ERP's own total, the total wins, shared the same way.
 * - Without usable totals, the site's credits alone, for an F the student hasn't passed
 *   since (a later row of the same course with credits).
 *
 * Anything else comes back unchanged.
 */
export function creditFailedCourses<T extends GradeRow>(rows: T[], totals: GradeTotals | null, known: Readonly<Record<string, number>> = {}): T[] {
  const failed = rows.filter((r) => isF(r) && !(r.credits > 0));
  if (failed.length === 0) return rows;
  const site = (r: T) => {
    const cr = known[r.courseCode.trim().toUpperCase()];
    return typeof cr === 'number' && cr > 0 ? cr : null;
  };
  let owed: Map<T, number>;
  const { credits, points } = computeSGPA(rows);
  if (totals && Math.abs(points - totals.cumulative) <= 0.005) {
    const missing = Math.round((totals.declaredCredits - credits) * 2) / 2;
    if (!(missing > 0)) return rows;
    const listed = failed.filter((r) => site(r) != null);
    const unlisted = failed.filter((r) => site(r) == null);
    const fromSite = listed.reduce((n, r) => n + site(r)!, 0);
    const agrees = listed.length > 0 && (unlisted.length > 0 ? fromSite < missing : fromSite === missing);
    owed = agrees
      ? new Map([...listed.map((r) => [r, site(r)!] as const), ...(unlisted.length > 0 ? shareOut(unlisted, missing - fromSite) : [])])
      : shareOut(failed, missing);
  } else {
    // Passed since: a later row with credits and a declared pass. One not declared yet (a retake
    // still waiting for its result) clears nothing.
    const cleared = new Set(rows.filter((r) => r.credits > 0 && !isF(r) && gradePointOf(r) != null).map((r) => r.courseCode.trim().toUpperCase()));
    owed = new Map(failed.filter((r) => site(r) != null && !cleared.has(r.courseCode.trim().toUpperCase())).map((r) => [r, site(r)!] as const));
    if (owed.size === 0) return rows;
  }
  return rows.map((r) => (owed.has(r) ? { ...r, credits: owed.get(r)! } : r));
}

/** A course the ERP lists for a semester on its Courses tab (one row per class type there). */
export interface RegisteredCourse {
  academicYear: string;
  semester: string;
  code: string;
  title: string;
}

/** "2026-2027" and "2026 – 2027", "Odd Sem" and "odd  sem" are the same term (yearKey, semesterKey). */
export function sameTermLabel(a: { academicYear: string; semester: string }, b: { academicYear: string; semester: string }): boolean {
  return yearKey(a.academicYear) === yearKey(b.academicYear) && semesterKey(a.semester) === semesterKey(b.semester);
}

/**
 * Courses the ERP lists for a semester that already has grades, with no grade of their own
 * yet: a result still to come (a language course graded late, say), so that semester's SGPA
 * and the CGPA aren't final. By semester key, each course once, in the Courses tab's order.
 */
export function awaitingResults(semesters: SemesterResult[], registered: readonly RegisteredCourse[]): Map<string, { code: string; title: string }[]> {
  const out = new Map<string, { code: string; title: string }[]>();
  for (const s of semesters) {
    // Graded means a result is declared: a withheld, incomplete or not-declared row is still to come.
    const graded = new Set(s.courses.filter((c) => gradePointOf(c) != null).map((c) => c.courseCode.trim().toUpperCase()));
    const seen = new Set<string>();
    const missing: { code: string; title: string }[] = [];
    for (const r of registered) {
      if (!sameTermLabel(r, s)) continue;
      const code = r.code.trim().toUpperCase();
      if (!code || graded.has(code) || seen.has(code)) continue;
      seen.add(code);
      missing.push({ code: r.code.trim(), title: r.title.replace(/\s+/g, ' ').trim() || r.code.trim() });
    }
    if (missing.length > 0) out.set(s.key, missing);
  }
  return out;
}

/** CGPA and one SGPA per (academic year, semester), as a sync stores them on the snapshot. */
export function computeGpa(rows: GradeRow[]): {
  cgpa: number | null;
  terms: { key: string; academicYear: string; semester: string; sgpa: number | null; credits: number }[];
} {
  const { semesters } = groupBySemester(rows);
  return {
    cgpa: computeCGPA(rows).gpa,
    terms: semesters.map((t) => ({ key: t.key, academicYear: t.academicYear, semester: t.semester, sgpa: t.gpa, credits: t.credits })),
  };
}

/**
 * Finds a grade row's own detail (the marks on its View page): by course, year and semester,
 * however the ERP spelt the term (yearKey, semesterKey). By course code alone only when the
 * course has one attempt on both lists: with a failed attempt and a retake, one attempt's
 * marks must never show against the other.
 */
export function gradeDetailLookup<D extends { code: string; academicYear: string; semester: string }>(
  rows: readonly Pick<GradeRow, 'courseCode' | 'academicYear' | 'semester'>[],
  details: readonly D[],
): (row: Pick<GradeRow, 'courseCode' | 'academicYear' | 'semester'>) => D | undefined {
  const code = (c: string) => c.trim().toUpperCase();
  const keyOf = (c: string, y: string, s: string) => `${code(c)}|${yearKey(y)}|${semesterKey(s)}`;
  const exact = new Map<string, D>();
  const byCode = new Map<string, D[]>();
  for (const d of details) {
    exact.set(keyOf(d.code, d.academicYear, d.semester), d);
    byCode.set(code(d.code), [...(byCode.get(code(d.code)) ?? []), d]);
  }
  const attempts = new Map<string, number>();
  for (const r of rows) attempts.set(code(r.courseCode), (attempts.get(code(r.courseCode)) ?? 0) + 1);
  return (r) => {
    const hit = exact.get(keyOf(r.courseCode, r.academicYear, r.semester));
    if (hit) return hit;
    // A course taken once: its page whatever the year is labelled.
    const same = byCode.get(code(r.courseCode));
    return same?.length === 1 && (attempts.get(code(r.courseCode)) ?? 0) <= 1 ? same[0] : undefined;
  };
}
