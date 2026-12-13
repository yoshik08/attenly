/**
 * Estimate CGPA: this term's grades projected from the internals already on the ERP,
 * each course's evaluation plan (its handout), and what the student expects to score
 * in everything not marked yet.
 *
 * - A course's total is out of 100: Σ weighted marks the ERP has, plus, for each
 *   component still unmarked, its weightage × the share the student expects.
 * - Components are matched by name between the internals and the handout. One that
 *   is on the internals but not in the handout still counts with the ERP's weight.
 * - A course with no handout gets one "rest of the course" component: whatever weight
 *   the internals don't account for.
 * - Grade from the total (absolute grading, rounded to a whole mark): O 90+, A+ 80+,
 *   A 70+, B+ 60+, B 50+, C 45+, P 40+, else F. Courses graded relatively can differ.
 * - SGPA/CGPA use lib/gpa.ts, so 0-credit courses count nowhere.
 */
import { computeCGPA, computeSGPA, type GradeRow } from './gpa';
import type { Handout } from './erp/records-parse';

/** The parts of an internal course this needs (lib/erp/records-parse.ts InternalCourse). */
export interface InternalLike {
  code: string;
  title: string;
  components: { name: string; marked: boolean; weight?: number | null; weighted?: number | null }[];
}

export interface KnownPart {
  name: string;
  weight: number;
  weighted: number;
}

export interface UnknownPart {
  /** Stable within a course: the normalised component name. */
  key: string;
  name: string;
  /** Out of the course's 100. */
  weight: number;
  max: number | null;
}

export interface CourseEstimate {
  code: string;
  title: string;
  /** From the handout; null when there is none (the student is asked). */
  credits: number | null;
  known: KnownPart[];
  unknown: UnknownPart[];
  /** Weighted marks already secured. */
  secured: number;
  /** Whether the plan came from a handout. */
  fromHandout: boolean;
}

export const GRADE_BANDS: readonly { min: number; grade: string; point: number }[] = [
  { min: 90, grade: 'O', point: 10 },
  { min: 80, grade: 'A+', point: 9 },
  { min: 70, grade: 'A', point: 8 },
  { min: 60, grade: 'B+', point: 7 },
  { min: 50, grade: 'B', point: 6 },
  { min: 45, grade: 'C', point: 5 },
  { min: 40, grade: 'P', point: 4 },
  { min: -Infinity, grade: 'F', point: 0 },
];

export function gradeFor(total: number): { grade: string; point: number } {
  const t = Math.round(total);
  const b = GRADE_BANDS.find((x) => t >= x.min)!;
  return { grade: b.grade, point: b.point };
}

/** "Mid-Term Examination (Descriptive)" → "midtermexaminationdescriptive". */
export const componentKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '');

const round2 = (n: number) => Math.round(n * 100) / 100;

/** One estimate per course on either list, in the internals' order, then handout-only courses. */
export function buildEstimates(internals: InternalLike[], handouts: Handout[]): CourseEstimate[] {
  const byCode = new Map(handouts.map((h) => [h.code.trim().toUpperCase(), h]));
  const out: CourseEstimate[] = [];
  const seen = new Set<string>();

  const one = (code: string, title: string, comps: InternalLike['components'], h: Handout | undefined): CourseEstimate => {
    const marked = new Map<string, KnownPart>();
    const pending = new Map<string, { name: string; weight: number | null }>();
    for (const c of comps) {
      const k = componentKey(c.name);
      if (c.marked && c.weighted != null) marked.set(k, { name: c.name, weight: c.weight ?? 0, weighted: c.weighted });
      else pending.set(k, { name: c.name, weight: c.weight ?? null });
    }
    const known: KnownPart[] = [...marked.values()];
    const unknown: UnknownPart[] = [];
    const plan = h?.components ?? [];
    if (plan.length > 0) {
      for (const p of plan) {
        const k = componentKey(p.name);
        if (!marked.has(k)) unknown.push({ key: k, name: p.name, weight: p.weight, max: p.max });
      }
    } else {
      // No plan: the unmarked internals with a weight, then whatever the internals leave of 100.
      let listed = known.reduce((a, c) => a + c.weight, 0);
      for (const [k, p] of pending) {
        if (p.weight != null && p.weight > 0) {
          unknown.push({ key: k, name: p.name, weight: p.weight, max: null });
          listed += p.weight;
        }
      }
      const rest = round2(100 - listed);
      if (rest > 0) unknown.push({ key: 'rest', name: 'Rest of the course (end semester)', weight: rest, max: null });
    }
    return {
      code,
      title,
      credits: h?.credits ?? null,
      known,
      unknown,
      secured: round2(known.reduce((a, c) => a + c.weighted, 0)),
      fromHandout: plan.length > 0,
    };
  };

  for (const c of internals) {
    const code = c.code.trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const h = byCode.get(code);
    out.push(one(c.code, c.title || h?.title || c.code, c.components, h));
  }
  for (const h of handouts) {
    const code = h.code.trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(one(h.code, h.title, [], h));
  }
  return out;
}

/** The student's own average so far (percent of the weight marked), as a starting guess. */
export function averageSoFar(courses: CourseEstimate[]): number | null {
  let w = 0;
  let got = 0;
  for (const c of courses) {
    for (const k of c.known) {
      if (k.weight <= 0) continue;
      w += k.weight;
      got += k.weighted;
    }
  }
  return w > 0 ? Math.max(0, Math.min(100, Math.round((got / w) * 100))) : null;
}

/** expect[course code][component key] = percent of that component expected. */
export type Expectations = Record<string, Record<string, number>>;

export function projectedTotal(c: CourseEstimate, expect: Record<string, number> | undefined, fallback: number): number {
  let t = c.secured;
  for (const u of c.unknown) t += (u.weight * Math.max(0, Math.min(100, expect?.[u.key] ?? fallback))) / 100;
  return round2(Math.min(100, t));
}

export interface Projection {
  courses: { code: string; total: number; grade: string; point: number; credits: number | null }[];
  sgpa: number | null;
  cgpa: number | null;
  /** Credits this term adds (counted ones only). */
  termCredits: number;
}

/**
 * The term's projected grades, its SGPA, and the CGPA once they join the past results.
 * Past rows for the same course codes are left out (the projection replaces them).
 */
export function project(
  courses: CourseEstimate[],
  expect: Expectations,
  credits: Record<string, number>,
  pastRows: GradeRow[],
  fallback: number,
): Projection {
  const rows: GradeRow[] = [];
  const list = courses.map((c) => {
    const total = projectedTotal(c, expect[c.code], fallback);
    const { grade, point } = gradeFor(total);
    const cr = c.credits ?? credits[c.code] ?? null;
    if (cr != null) rows.push({ courseCode: c.code, courseName: c.title, grade, gradePoint: point, credits: cr, academicYear: '', semester: '' });
    return { code: c.code, total, grade, point, credits: cr };
  });
  const codes = new Set(courses.map((c) => c.code.trim().toUpperCase()));
  const past = pastRows.filter((r) => !codes.has(r.courseCode.trim().toUpperCase()));
  const term = computeSGPA(rows);
  return { courses: list, sgpa: term.gpa, cgpa: computeCGPA([...past, ...rows]).gpa, termCredits: term.credits };
}
