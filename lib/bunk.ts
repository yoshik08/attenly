/**
 * "Estimate bunk days" (Forecast): the most whole days you can skip between now and the
 * last instruction day and still finish every course at or above a target, attending
 * every other class. Pure maths over the timetable; nothing here knows about the screen.
 *
 * Which days: each course has a budget, the weighted classes it can lose and still round
 * to the target at the end (lib/math.ts, the ERP's formula). Skipping a day spends some of
 * the budget of every course on it. Days are taken one at a time, always the one that
 * spends the least of the budgets it touches, measured against how much each has left, so
 * a day full of a course with room to spare goes before a day with the one course that is
 * tight. That is a greedy answer to a packing problem: it finds the most days in practice,
 * not by proof. Two days that cost the same: the later one first, so the cushion is built
 * before it is spent.
 */
import { emptyPlan, sandboxPct, weightedSums, type ComponentKey, type SandboxPlan, type SubjectAttendance, type TcbrMap, type Weights } from './math';

export interface BunkDayInput {
  /** YYYY-MM-DD */
  key: string;
  /** The classes still to come that day: one entry per period. */
  periods: { code: string; type: ComponentKey }[];
}

export interface BunkPlan {
  /** The days to skip, earliest first. */
  skip: string[];
  /** Days in the window that hold classes. */
  classDays: number;
  /** Each course's figure on the last day with those days skipped (null: nothing counts yet). */
  final: Record<string, number | null>;
  /** Each course's figure on the last day attending everything. */
  best: Record<string, number | null>;
  /** Courses under the target even attending every class left: no day with one of them is skipped. */
  short: string[];
  /** The course(s) that left no room for another day, when some do. */
  tightest: string[];
}

function clonePlan(p: SandboxPlan): SandboxPlan {
  return { L: { ...p.L }, T: { ...p.T }, P: { ...p.P }, S: { ...p.S } };
}

export function planBunkDays(opts: {
  subjects: SubjectAttendance[];
  weights: Weights;
  tcbrOf: (code: string) => TcbrMap | undefined;
  target: number;
  days: BunkDayInput[];
}): BunkPlan {
  const { subjects, weights, tcbrOf, target } = opts;
  const byCode = new Map(subjects.map((s) => [s.code, s]));
  const days = opts.days.filter((d) => d.periods.some((p) => byCode.has(p.code)));

  // Every class left, attended.
  const plan = new Map<string, SandboxPlan>();
  const load = new Map<string, Map<string, Record<ComponentKey, number>>>();
  for (const d of days) {
    const per = new Map<string, Record<ComponentKey, number>>();
    for (const p of d.periods) {
      if (!byCode.has(p.code)) continue;
      const counts = per.get(p.code) ?? { L: 0, T: 0, P: 0, S: 0 };
      counts[p.type] += 1;
      per.set(p.code, counts);
      const pl = plan.get(p.code) ?? emptyPlan();
      pl[p.type].attend += 1;
      plan.set(p.code, pl);
    }
    load.set(d.key, per);
  }

  const pctOf = (code: string, pl: SandboxPlan | undefined) => {
    const s = byCode.get(code)!;
    return sandboxPct(s, weights, pl ?? emptyPlan(), tcbrOf(code));
  };
  const best: Record<string, number | null> = {};
  for (const s of subjects) best[s.code] = pctOf(s.code, plan.get(s.code));
  const short = subjects.filter((s) => best[s.code] != null && best[s.code]! < target).map((s) => s.code);
  const shortSet = new Set(short);

  /** The plan of `code` with day `key`'s classes of it moved from attended to skipped. */
  const skipped = (code: string, key: string): SandboxPlan => {
    const next = clonePlan(plan.get(code) ?? emptyPlan());
    const counts = load.get(key)?.get(code);
    if (counts) {
      for (const k of ['L', 'T', 'P', 'S'] as ComponentKey[]) {
        next[k].attend -= counts[k];
        next[k].skip += counts[k];
      }
    }
    return next;
  };
  const fits = (key: string) => {
    for (const code of load.get(key)?.keys() ?? []) {
      if (shortSet.has(code)) return false;
      const p = pctOf(code, skipped(code, key));
      if (p != null && p < target) return false;
    }
    return true;
  };
  /** What a day spends: each course's weighted classes on it over the room that course has left. */
  const costOf = (key: string) => {
    let cost = 0;
    for (const [code, counts] of load.get(key) ?? []) {
      const { attW, condW } = weightedSums(byCode.get(code)!, weights, tcbrOf(code), plan.get(code));
      // Room above the line: what attendance can drop by and still round up to the target.
      const room = Math.max(1e-6, attW - ((target - 1) * condW) / 100);
      let spend = 0;
      for (const k of ['L', 'T', 'P', 'S'] as ComponentKey[]) spend += counts[k] * (weights[k] ?? 0);
      cost += spend / room;
    }
    return cost;
  };

  const left = new Set(days.map((d) => d.key));
  const skip: string[] = [];
  for (;;) {
    let pick: string | null = null;
    let pickCost = Infinity;
    for (const key of left) {
      if (!fits(key)) continue;
      const c = costOf(key);
      if (c < pickCost - 1e-9 || (Math.abs(c - pickCost) <= 1e-9 && pick != null && key > pick)) {
        pick = key;
        pickCost = c;
      }
    }
    if (pick == null) break;
    for (const code of load.get(pick)?.keys() ?? []) plan.set(code, skipped(code, pick));
    left.delete(pick);
    skip.push(pick);
  }

  const final: Record<string, number | null> = {};
  for (const s of subjects) final[s.code] = pctOf(s.code, plan.get(s.code));
  // What stopped it: of the courses on the days still open, the ones that would drop under the target.
  const tight = new Set<string>();
  for (const key of left) {
    for (const code of load.get(key)?.keys() ?? []) {
      if (shortSet.has(code)) continue;
      const p = pctOf(code, skipped(code, key));
      if (p != null && p < target) tight.add(code);
    }
  }
  return { skip: skip.sort(), classDays: days.length, final, best, short, tightest: [...tight] };
}
