/**
 * SGPA per semester and CGPA overall, from the ERP's grade list (snapshot.cgpaRows).
 *
 * - A semester is (Reg Academic Year, Reg Sem): never a year alone, never a code prefix.
 *   Each gets its own SGPA = Σ(grade point × credits) / Σ credits over its courses only.
 * - Grade points: the ERP's printed Grade Point when present, else O 10, A+ 9, A 8, B+ 7,
 *   B 6, C 5, P 4, F 0.
 * - 0-credit courses add nothing to either sum (whatever point is printed for them).
 * - F: 0 points, credits still count. Absent / not yet declared: left out until declared.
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

/** Rows grouped by (academic year, semester), oldest first; rows with no semester or year apart. */
export function groupBySemester(rows: GradeRow[]): { semesters: SemesterResult[]; unclassified: GradeRow[] } {
  const by = new Map<string, { academicYear: string; semester: string; courses: GradeRow[] }>();
  const unclassified: GradeRow[] = [];
  for (const r of rows) {
    const academicYear = r.academicYear.trim();
    const semester = r.semester.trim();
    if (!academicYear || !semester) {
      unclassified.push(r);
      continue;
    }
    const key = `${academicYear}::${semester}`;
    const g = by.get(key) ?? { academicYear, semester, courses: [] };
    g.courses.push(r);
    by.set(key, g);
  }
  const semesters = [...by.entries()].map(([key, g]) => ({ key, ...g, ...computeSGPA(g.courses) }));
  semesters.sort(compareTerms);
  return { semesters, unclassified };
}

/** CGPA over every declared course (unclassified ones too: they are still results). */
export function computeCGPA(rows: GradeRow[]): GpaResult {
  return computeSGPA(rows);
}

/** A course the ERP lists for a semester on its Courses tab (one row per class type there). */
export interface RegisteredCourse {
  academicYear: string;
  semester: string;
  code: string;
  title: string;
}

/** "2026-2027" and "2026 – 2027", "Odd Sem" and "odd  sem" are the same term. */
const termPart = (s: string) => s.replace(/[–—]/g, '-').replace(/\s+/g, '').toLowerCase();

/**
 * Courses the ERP lists for a semester that already has grades, with no grade of their own
 * yet: a result still to come (a language course graded late, say), so that semester's SGPA
 * and the CGPA aren't final. By semester key, each course once, in the Courses tab's order.
 */
export function awaitingResults(semesters: SemesterResult[], registered: readonly RegisteredCourse[]): Map<string, { code: string; title: string }[]> {
  const out = new Map<string, { code: string; title: string }[]>();
  for (const s of semesters) {
    const graded = new Set(s.courses.map((c) => c.courseCode.trim().toUpperCase()));
    const seen = new Set<string>();
    const missing: { code: string; title: string }[] = [];
    for (const r of registered) {
      if (termPart(r.academicYear) !== termPart(s.academicYear) || termPart(r.semester) !== termPart(s.semester)) continue;
      const code = r.code.trim().toUpperCase();
      if (!code || graded.has(code) || seen.has(code)) continue;
      seen.add(code);
      missing.push({ code: r.code.trim(), title: r.title.replace(/\s+/g, ' ').trim() || r.code.trim() });
    }
    if (missing.length > 0) out.set(s.key, missing);
  }
  return out;
}
