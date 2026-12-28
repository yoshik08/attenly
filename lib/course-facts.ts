/**
 * What the course code's hover card says: the student's section for each class type, and the
 * course's credits. Sections come from the ERP profile's Courses tab, credits from the batch's
 * programme site or the grade list, and otherwise from the weekly hours (marked as worked out).
 */
import type { ComponentKey } from './math';
import type { CourseClass } from './erp/records-parse';
import type { TimetableDay } from './erp/parsers';
import { classesInTerm } from './faculty';

export interface CourseFacts {
  /** Section(s) per class type, in L-T-P-S order; empty when the Courses tab doesn't list the course. */
  sections: { k: ComponentKey; section: string }[];
  credits: number | null;
  /** The credits are worked out from the timetable's weekly hours, not read from KL. */
  approx: boolean;
}

const ORDER: ComponentKey[] = ['L', 'T', 'P', 'S'];

/** Credits from the weekly hours, KL style: a credit per lecture or tutorial hour, per 2 practical hours, per 4 skilling hours. */
export function creditsFrom(weekly: ReadonlyMap<string, number>): number {
  const h = (t: string) => weekly.get(t) ?? 0;
  return h('L') + h('T') + h('P') / 2 + h('S') / 4;
}

export const fmtCredits = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, ''));

export function courseFacts(
  code: string,
  from: {
    classes?: readonly CourseClass[] | null;
    term?: { yearLabel?: string; semester?: string } | null;
    timetable?: readonly TimetableDay[] | null;
    /** The programme site's credits, by course code (upper case). */
    credits?: Readonly<Record<string, number>> | null;
    /** The grade list: a failed course is printed with 0 credits, so only positive ones count. */
    results?: readonly { courseCode: string; credits: number }[] | null;
  },
): CourseFacts {
  const mine = classesInTerm((from.classes ?? []).filter((c) => c.code.trim() === code), from.term);
  const sections = ORDER.flatMap((k) => {
    const names = [...new Set(mine.filter((c) => c.ltps.trim().toUpperCase() === k).map((c) => c.section.trim()))].filter(Boolean);
    return names.length > 0 ? [{ k, section: names.join(', ') }] : [];
  });

  const known = from.credits?.[code.trim().toUpperCase()] ?? from.results?.find((r) => r.courseCode.trim() === code && r.credits > 0)?.credits;
  if (known != null) return { sections, credits: known, approx: false };

  const weekly = new Map<string, number>();
  for (const d of from.timetable ?? []) for (const p of d.periods) if (p.subjectCode === code && p.type) weekly.set(p.type, (weekly.get(p.type) ?? 0) + 1);
  const worked = creditsFrom(weekly);
  return { sections, credits: worked > 0 ? worked : null, approx: worked > 0 };
}
