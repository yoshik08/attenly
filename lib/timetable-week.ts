/**
 * The timetable screen's week, shaped for drawing: back-to-back periods of one class as one
 * block, the rows of period numbers (with gaps for breaks), and a course's budget in two words.
 */
import { periodOrder, runsOn, sortPeriods, type CourseSummary } from '@/lib/insights';
import type { ComponentKey } from '@/lib/math';
import type { TimetablePeriod } from '@/lib/erp/parsers';

/** Back-to-back periods of the same class, drawn as one block (a break between them makes two). */
export interface Block {
  day: string;
  code: string;
  type: ComponentKey | null;
  room: string;
  from: number;
  to: number;
  periods: TimetablePeriod[];
}

export type Row = { kind: 'period'; n: number; sample: TimetablePeriod } | { kind: 'gap'; after: number };

export function blocksOf(day: string, periods: TimetablePeriod[]): Block[] {
  const out: Block[] = [];
  for (const p of sortPeriods(periods)) {
    const n = periodOrder(p);
    const last = out[out.length - 1];
    if (
      last &&
      last.code === p.subjectCode &&
      last.type === p.type &&
      last.room === p.room &&
      n === last.to + 1 &&
      runsOn(last.periods[last.periods.length - 1], p)
    ) {
      last.to = n;
      last.periods.push(p);
    } else {
      out.push({ day, code: p.subjectCode, type: p.type, room: p.room, from: n, to: n, periods: [p] });
    }
  }
  return out;
}

/** The most you can skip, or the fewest you must attend, for one course. */
export function budgetShort(s: CourseSummary | undefined): string | null {
  if (!s || s.basis == null) return null;
  if (s.basis >= s.target) {
    let spare: number | null = null;
    for (const c of s.components) {
      const v = c.budget?.spare;
      if (v != null && Number.isFinite(v) && (spare == null || v > spare)) spare = v;
    }
    return spare ? `${spare} to spare` : 'none to spare';
  }
  let need: number | null = null;
  for (const c of s.components) {
    const v = c.budget?.needed;
    if (v != null && Number.isFinite(v) && v > 0 && (need == null || v < need)) need = v;
  }
  return need != null ? `attend ${need}` : 'out of reach';
}

/** Every period number the week uses (each with a period that has a time, when one does), and a gap row wherever the numbers skip (a break). */
export function periodRows(all: TimetablePeriod[]): Row[] {
  const samples = new Map<number, TimetablePeriod>();
  for (const p of all) {
    const n = periodOrder(p);
    const known = samples.get(n);
    if (!known || (!known.start && p.start)) samples.set(n, p);
  }
  const nums = [...samples.keys()].sort((a, b) => a - b);
  const out: Row[] = [];
  nums.forEach((n, i) => {
    if (i > 0 && n - nums[i - 1] > 1) out.push({ kind: 'gap', after: nums[i - 1] });
    out.push({ kind: 'period', n, sample: samples.get(n)! });
  });
  return out;
}
