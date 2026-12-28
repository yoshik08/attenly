/**
 * Who teaches each class type of each course, from the ERP profile's Courses tab
 * (lib/erp/records.ts, the `courses` set). The tab lists every term the student was
 * ever mapped to, so a course's faculty come from the synced term when the tab has
 * it, and otherwise from the newest term that lists the course.
 */
import type { ComponentKey } from './math';
import type { CourseClass } from './erp/records-parse';
import type { TimetableDay } from './erp/parsers';

/** course code -> class type -> faculty, in the ERP's order, name-cased ("Ravi Kumar, Sita Lakshmi"). */
export type FacultyMap = Record<string, Partial<Record<ComponentKey, string>>>;

const KEYS = new Set<ComponentKey>(['L', 'T', 'P', 'S']);

/** Odd, then Even, then Term 3 / summer / anything else, within one academic year. */
function termRank(semester: string): number {
  if (/odd/i.test(semester)) return 1;
  if (/even/i.test(semester)) return 2;
  return 3;
}

/** "2026-2027" → 2026 (unknown labels sort first). */
function yearOf(label: string): number {
  const m = /(\d{4})/.exec(label);
  return m ? Number(m[1]) : 0;
}

/**
 * A person's name as the ERP has it: double spaces closed up, and a shouted one put in name
 * case ("LAKSHMI K A" → "Lakshmi K A"). Not courseTitle, which sets a title's small words in
 * lower case: in a name, A is an initial.
 */
export function personName(raw: string): string {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (/[a-z]/.test(name) || !/[A-Z]{3}/.test(name)) return name;
  return name.toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/** One course's classes in the synced term, or in the newest term that lists it when the synced one doesn't. */
export function classesInTerm(rows: readonly CourseClass[], term?: { yearLabel?: string; semester?: string } | null): CourseClass[] {
  const inTerm = term?.yearLabel && term.semester ? rows.filter((r) => r.academicYear === term.yearLabel && r.semester === term.semester) : [];
  if (inTerm.length > 0) return inTerm;
  const rank = (r: CourseClass) => yearOf(r.academicYear) * 10 + termRank(r.semester);
  const newest = Math.max(...rows.map(rank));
  return rows.filter((r) => rank(r) === newest);
}

/**
 * Faculty per course and class type. `term` is the synced term (its year label and
 * semester name, as the Courses tab prints them); `timetable` fills in a class whose
 * faculty the Courses tab doesn't list, when the timetable cell names one.
 */
export function facultyOf(
  classes: readonly CourseClass[] | null | undefined,
  term?: { yearLabel?: string; semester?: string } | null,
  timetable?: readonly TimetableDay[] | null,
): FacultyMap {
  const byCode = new Map<string, CourseClass[]>();
  for (const c of classes ?? []) {
    if (!c.code || !c.faculty.trim()) continue;
    const code = c.code.trim();
    byCode.set(code, [...(byCode.get(code) ?? []), c]);
  }

  const out: FacultyMap = {};
  for (const [code, rows] of byCode) {
    const pick = classesInTerm(rows, term);
    const types: Partial<Record<ComponentKey, string[]>> = {};
    for (const r of pick) {
      const k = r.ltps.trim().toUpperCase() as ComponentKey;
      if (!KEYS.has(k)) continue;
      const name = personName(r.faculty);
      const list = (types[k] ??= []);
      if (!list.includes(name)) list.push(name);
    }
    const row: Partial<Record<ComponentKey, string>> = {};
    for (const [k, names] of Object.entries(types) as [ComponentKey, string[]][]) row[k] = names.join(', ');
    if (Object.keys(row).length > 0) out[code] = row;
  }

  // A timetable cell that names its teacher covers a class the Courses tab doesn't.
  for (const day of timetable ?? []) {
    for (const p of day.periods) {
      if (!p.subjectCode || !p.type || !p.faculty?.trim()) continue;
      const row = (out[p.subjectCode] ??= {});
      row[p.type] ??= personName(p.faculty);
    }
  }
  return out;
}

/** Everyone teaching a course, once each: "Ravi Kumar, Sita Lakshmi". */
export function courseFaculty(map: FacultyMap, code: string): string {
  const names: string[] = [];
  for (const v of Object.values(map[code] ?? {})) for (const n of (v ?? '').split(', ')) if (n && !names.includes(n)) names.push(n);
  return names.join(', ');
}
