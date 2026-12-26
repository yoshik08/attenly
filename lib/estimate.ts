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
 * - Only courses whose result isn't announced yet are estimated (splitAnnounced): a course
 *   the ERP already graded for that term, or passed in any term, is the ERP's grade.
 */
import { computeCGPA, computeSGPA, gradePointOf, semesterKey, yearKey, type GradeRow } from './gpa';
import type { Handout } from './erp/records-parse';
import { pblBatch } from './program';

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
  /** An earlier term's course still waiting for its result: that term, as the ERP names it ("Odd Sem 2026-2027"). */
  from?: string;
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

/**
 * Keys for a list of components, in order: componentKey, and for a second (third, …) one
 * under the same key, that key with "#2" ("#3", …). Two components that read alike ("Lab
 * Exam", "Lab Exam") stay two, and the nth of the internals meets the nth of the handout;
 * a name met once keeps its plain key, so expectations saved against it still apply.
 */
function uniqueKeys(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const k = componentKey(name);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return n === 1 ? k : `${k}#${n}`;
  });
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * One estimate per course on either list, in the internals' order, then handout-only courses.
 * `siteCredits` (by course code) stands in for a course whose handout gives none.
 */
export function buildEstimates(internals: InternalLike[], handouts: Handout[], siteCredits: Readonly<Record<string, number>> = {}): CourseEstimate[] {
  const byCode = new Map(handouts.map((h) => [h.code.trim().toUpperCase(), h]));
  const out: CourseEstimate[] = [];
  const seen = new Set<string>();

  const one = (code: string, title: string, comps: InternalLike['components'], h: Handout | undefined): CourseEstimate => {
    const marked = new Map<string, KnownPart>();
    const pending = new Map<string, { name: string; weight: number | null }>();
    const compKeys = uniqueKeys(comps.map((c) => c.name));
    comps.forEach((c, i) => {
      const k = compKeys[i];
      if (c.marked && c.weighted != null) marked.set(k, { name: c.name, weight: c.weight ?? 0, weighted: c.weighted });
      else pending.set(k, { name: c.name, weight: c.weight ?? null });
    });
    const known: KnownPart[] = [...marked.values()];
    const unknown: UnknownPart[] = [];
    const plan = h?.components ?? [];
    if (plan.length > 0) {
      const planKeys = uniqueKeys(plan.map((p) => p.name));
      plan.forEach((p, i) => {
        const k = planKeys[i];
        if (!marked.has(k)) unknown.push({ key: k, name: p.name, weight: p.weight, max: p.max });
      });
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
      credits: h?.credits ?? siteCredits[code.trim().toUpperCase()] ?? null,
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

/**
 * A course's components with the maximum and weight its handout gives them, where the ERP has
 * none: what an unmarked component is worth, and, for one with question marks but no totals yet
 * (`summed`), its weighted marks, worked out the way the ERP does it (total ÷ maximum × weight).
 * The ERP's own figures are never replaced, and a maximum smaller than the marks is another paper's.
 */
export function withPlan<C extends { name: string; marked?: boolean; summed?: boolean; total?: number | null; max?: number | null; weight?: number | null; weighted?: number | null }>(
  components: readonly C[],
  plan: readonly { name: string; weight: number; max: number | null }[],
): C[] {
  const keys = uniqueKeys(components.map((c) => c.name));
  const planKeys = uniqueKeys(plan.map((p) => p.name));
  return components.map((c, i) => {
    const p = plan[planKeys.indexOf(keys[i])];
    const max = c.max ?? p?.max ?? null;
    const weight = c.weight ?? p?.weight ?? null;
    if (!c.marked) return weight == null ? c : { ...c, max, weight };
    if (!c.summed || c.total == null || c.weighted != null) return c;
    if (!max || weight == null || c.total > max) return c;
    return { ...c, max, weight, weighted: Math.round((c.total / max) * weight * 1000) / 1000 };
  });
}

/** Internals are worth 60 of a trimester course's 100; the term-end exam and project the other 40. */
const PBL_INTERNALS = 60;
const PBL_WEIGHTS: readonly { is: RegExp; weight: number }[] = [
  { is: /^mid[\s-]*term/i, weight: 12 },
  { is: /^in[\s-]*term practical/i, weight: 6 },
  { is: /^moocs?\b/i, weight: 6 },
  { is: /^project continuous/i, weight: 8 },
  { is: /^practical continuous/i, weight: 8 },
];
/** Components the plan prices only together, at 20: how a course with several of them splits it isn't published. */
const PBL_ENGAGEMENT = /active learning|adaptive learning|global challenges|global certification/i;

/**
 * What a trimester (PBL) course's components are worth when its handout isn't on the ERP: KL gives
 * every such course one evaluation plan, "regardless of L-T-P-S configuration" (y25btech.klef.in and
 * y26btech.klef.in, Evaluation Plans, "Project-Based Learning · Universal"). Components it doesn't
 * price are left out, and so is every course that isn't a trimester one (its code ends in E).
 *
 * Two are read into the plan only when the course then comes to exactly its 60: a lone engagement
 * component is the whole 20, and a skill course's "Skilling Continuous Evaluation" is its practical one.
 */
export function pblPlan(code: string, components: readonly { name: string; weight?: number | null }[]): { name: string; weight: number; max: null }[] {
  if (!pblBatch([code])) return [];
  const listed = components.map((c) => c.weight ?? PBL_WEIGHTS.find((w) => w.is.test(c.name.trim()))?.weight ?? null);
  const alone = (is: RegExp) => components.filter((c) => is.test(c.name)).length === 1;
  const read = components.map((c, i) => {
    if (listed[i] != null) return listed[i];
    if (PBL_ENGAGEMENT.test(c.name) && alone(PBL_ENGAGEMENT)) return 20;
    if (/^skill(ing)? continuous/i.test(c.name.trim()) && alone(/^\s*(skill(ing)?|practical) continuous/i)) return 8;
    return null;
  });
  const sum = (ws: readonly (number | null)[]) => ws.reduce<number>((a, w) => a + (w ?? 0), 0);
  const weights = read.every((w) => w != null) && sum(read) === PBL_INTERNALS ? read : listed;
  // Past 60 the course isn't on this plan.
  if (sum(weights) > PBL_INTERNALS) return [];
  return components.flatMap((c, i) => (weights[i] == null ? [] : [{ name: c.name, weight: weights[i], max: null }]));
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
 *
 * - The SGPA and the credits are the term's: the courses estimated for it together with the
 *   ones the ERP already graded for it (`term`, as My CGPA names it). An earlier term's
 *   course estimated alongside (`from`) counts toward the CGPA only.
 * - In the CGPA a projected course takes the place of its earlier rows (a failed attempt
 *   being retaken) only once it counts itself: without credits it isn't counted, and the
 *   earlier result stays.
 */
export function project(
  courses: CourseEstimate[],
  expect: Expectations,
  credits: Record<string, number>,
  pastRows: GradeRow[],
  fallback: number,
  term: { yearLabel: string; semester: string } | null = null,
): Projection {
  const termRows: GradeRow[] = [];
  const olderRows: GradeRow[] = [];
  const counted = new Set<string>();
  const list = courses.map((c) => {
    const total = projectedTotal(c, expect[c.code], fallback);
    const { grade, point } = gradeFor(total);
    const cr = c.credits ?? credits[c.code] ?? null;
    if (cr != null) {
      (c.from ? olderRows : termRows).push({ courseCode: c.code, courseName: c.title, grade, gradePoint: point, credits: cr, academicYear: '', semester: '' });
      counted.add(c.code.trim().toUpperCase());
    }
    return { code: c.code, total, grade, point, credits: cr };
  });
  const past = pastRows.filter((r) => !counted.has(r.courseCode.trim().toUpperCase()));
  // The term's own results already on My CGPA (a course projected here has none of its own yet).
  const graded = term ? past.filter((r) => gradePointOf(r) != null && sameTermName({ yearLabel: r.academicYear, semester: r.semester }, term)) : [];
  const sem = computeSGPA([...graded, ...termRows]);
  return { courses: list, sgpa: sem.gpa, cgpa: computeCGPA([...past, ...termRows, ...olderRows]).gpa, termCredits: sem.credits };
}


/** A course the ERP has already graded: its grade there, and the term it was graded for. */
export interface Announced {
  code: string;
  title: string;
  grade: string;
}

/**
 * The term's courses split into those still to be graded (estimated) and those whose result is
 * already on My CGPA, which aren't: graded for this very term, or passed in any term. An F from
 * an earlier term doesn't count, since that course is being taken again.
 */
export function splitAnnounced(
  courses: CourseEstimate[],
  pastRows: readonly GradeRow[],
  term: { yearLabel: string; semester: string } | null,
): { pending: CourseEstimate[]; announced: Announced[] } {
  const pending: CourseEstimate[] = [];
  const announced: Announced[] = [];
  for (const c of courses) {
    const code = c.code.trim().toUpperCase();
    const hit = pastRows.find((r) => {
      if (r.courseCode.trim().toUpperCase() !== code || gradePointOf(r) == null) return false;
      const sameTerm = term != null && sameTermName({ yearLabel: r.academicYear, semester: r.semester }, term);
      return sameTerm || r.grade.trim().toUpperCase() !== 'F';
    });
    if (hit) announced.push({ code: c.code, title: c.title, grade: hit.grade.trim() });
    else pending.push(c);
  }
  return { pending, announced };
}

/** Courses of earlier terms whose result isn't declared yet, grouped by the term they were registered in. */
export interface OlderPending {
  yearLabel: string;
  semester: string;
  codes: string[];
}

/**
 * Which earlier terms still have courses waiting for a result: every code the ERP lists as not yet
 * declared (or registered for a graded term without a grade), placed in the term the Courses tab
 * registered it for. Newest term first; terms in neither list are left out.
 */
export function olderPendingTerms(
  pendingCodes: readonly string[],
  registered: readonly { academicYear: string; semester: string; code: string }[],
): OlderPending[] {
  const want = new Set(pendingCodes.map((c) => c.trim().toUpperCase()).filter(Boolean));
  const by = new Map<string, OlderPending>();
  for (const r of registered) {
    const code = r.code.trim().toUpperCase();
    if (!want.has(code) || !r.academicYear.trim() || !r.semester.trim()) continue;
    const key = `${yearKey(r.academicYear)}|${semesterKey(r.semester)}`;
    const g = by.get(key) ?? { yearLabel: r.academicYear.trim(), semester: r.semester.trim(), codes: [] };
    if (!g.codes.includes(code)) g.codes.push(code);
    by.set(key, g);
  }
  const rank = (s: string) => (/odd/i.test(s) ? 1 : /even/i.test(s) ? 2 : 3);
  return [...by.values()].sort((a, b) => b.yearLabel.localeCompare(a.yearLabel) || rank(b.semester) - rank(a.semester));
}

/**
 * Whether a year and semester name the same term ("2026-2027" + "Odd Sem"), however the
 * dashes, spaces, case and the word "Sem" were written (lib/gpa.ts yearKey, semesterKey).
 */
export function sameTermName(a: { yearLabel: string; semester: string }, b: { yearLabel: string; semester: string }): boolean {
  return yearKey(a.yearLabel) === yearKey(b.yearLabel) && semesterKey(a.semester) === semesterKey(b.semester);
}

/**
 * The handouts that go with a term's internals: only a read for the same term (by the ERP's
 * year and semester ids). The ERP answers a term it doesn't have with another one, and that
 * term's evaluation plans and credits are not this one's. With no internals term to check
 * against, the handouts stand on their own.
 */
export function handoutsForTerm<H>(
  internalsTerm: { academicyear: string; semesterid: string } | null | undefined,
  handouts: { term: { academicyear: string; semesterid: string } | null; handouts: H[] } | null | undefined,
): H[] {
  if (!handouts) return [];
  if (internalsTerm && handouts.term && (internalsTerm.academicyear !== handouts.term.academicyear || internalsTerm.semesterid !== handouts.term.semesterid)) return [];
  return handouts.handouts;
}
