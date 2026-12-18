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
 * tight. That greedy pass is a first answer to a packing problem, not the best one: a
 * branch-and-bound search then looks for a set with more days, starting from the greedy
 * set and stopping after SEARCH_NODES steps: exact for a few weeks of days, and on a whole
 * semester never fewer days than the greedy set. Two days that cost the same: the later one first, so the cushion is built
 * before it is spent.
 *
 * A course on the timetable that the attendance snapshot doesn't have yet (no class of it
 * recorded) is planned as a course with nothing counted: its days are only skipped while
 * it still finishes at the target too.
 */
import { emptyPlan, sandboxExact, sandboxPct, weightedSums, type ComponentKey, type SandboxPlan, type SubjectAttendance, type TcbrMap, type Weights } from './math';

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
  /**
   * The class days not on the list, earliest first, each with the courses that need it:
   * skipping that day as well would leave them under the target (or they can't reach it at all).
   */
  attend: { key: string; need: string[] }[];
}

/** How many steps the exact search may take before it keeps the best set found so far. */
const SEARCH_NODES = 4_000;

const KEYS: ComponentKey[] = ['L', 'T', 'P', 'S'];

function nothingCounted(code: string): SubjectAttendance {
  return {
    code,
    title: code,
    components: { L: { conducted: 0, attended: 0 }, T: { conducted: 0, attended: 0 }, P: { conducted: 0, attended: 0 }, S: { conducted: 0, attended: 0 } },
  };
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
  /** Settings → Exact percentages: courses are held to the target by the two-decimal figure. */
  exact?: boolean;
}): BunkPlan {
  const { subjects, weights, tcbrOf, target } = opts;
  const sandbox = opts.exact ? sandboxExact : sandboxPct;
  const byCode = new Map(subjects.map((s) => [s.code, s]));
  // Courses on the timetable with nothing on the attendance page yet: planned from zero.
  for (const d of opts.days) for (const p of d.periods) if (p.code && !byCode.has(p.code)) byCode.set(p.code, nothingCounted(p.code));
  const all = [...byCode.values()];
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

  const attendAll = new Map([...plan].map(([code, pl]) => [code, clonePlan(pl)]));

  const pctOf = (code: string, pl: SandboxPlan | undefined) => {
    const s = byCode.get(code)!;
    return sandbox(s, weights, pl ?? emptyPlan(), tcbrOf(code));
  };
  const best: Record<string, number | null> = {};
  for (const s of all) best[s.code] = pctOf(s.code, plan.get(s.code));
  const short = all.filter((s) => best[s.code] != null && best[s.code]! < target).map((s) => s.code);
  const shortSet = new Set(short);

  /** The plan of `code` with day `key`'s classes of it moved from attended to skipped. */
  const skipped = (code: string, key: string): SandboxPlan => {
    const next = clonePlan(plan.get(code) ?? emptyPlan());
    const counts = load.get(key)?.get(code);
    if (counts) {
      for (const k of KEYS) {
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

  // Exact search for a set with more days than the greedy one, from the plan of every class attended.
  const better = searchMore({
    days: days.map((d) => d.key).filter((k) => ![...(load.get(k)?.keys() ?? [])].some((c) => shortSet.has(c))),
    load,
    start: (code) => attendAll.get(code) ?? emptyPlan(),
    ok: (code, pl) => {
      const p = pctOf(code, pl);
      return p == null || p >= target;
    },
    order: (k) => skip.indexOf(k),
    have: skip.length,
  });
  if (better) {
    skip.splice(0, skip.length, ...better);
    for (const [code, pl] of attendAll) plan.set(code, clonePlan(pl));
    for (const k of better) for (const code of load.get(k)?.keys() ?? []) plan.set(code, skipped(code, k));
    left.clear();
    for (const d of days) if (!better.includes(d.key)) left.add(d.key);
  }
  // Any day that still fits joins too (the search can stop early), so every day left really is needed.
  for (const key of [...left].sort().reverse()) {
    if (!fits(key)) continue;
    for (const code of load.get(key)?.keys() ?? []) plan.set(code, skipped(code, key));
    left.delete(key);
    skip.push(key);
  }

  const final: Record<string, number | null> = {};
  for (const s of all) final[s.code] = pctOf(s.code, plan.get(s.code));
  // What stopped it: of the courses on the days still open, the ones that would drop under the target.
  const tight = new Set<string>();
  const attend: BunkPlan['attend'] = [];
  for (const key of [...left].sort()) {
    const need: string[] = [];
    for (const code of load.get(key)?.keys() ?? []) {
      if (shortSet.has(code)) {
        need.push(code);
        continue;
      }
      const p = pctOf(code, skipped(code, key));
      if (p != null && p < target) {
        tight.add(code);
        need.push(code);
      }
    }
    attend.push({ key, need });
  }
  return { skip: skip.sort(), classDays: days.length, final, best, short, tightest: [...tight], attend };
}

/**
 * Branch and bound over the days: the largest set of days whose skipping keeps every course
 * `ok`, when it has more than `have` days; null otherwise (or when the step budget ran out
 * first). Days are tried in the greedy's order of preference, those it took first.
 */
function searchMore(o: {
  days: string[];
  load: Map<string, Map<string, Record<ComponentKey, number>>>;
  start: (code: string) => SandboxPlan;
  ok: (code: string, plan: SandboxPlan) => boolean;
  order: (key: string) => number;
  have: number;
}): string[] | null {
  const keys = [...o.days].sort((a, b) => {
    const ia = o.order(a);
    const ib = o.order(b);
    return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib) || (a < b ? 1 : -1);
  });
  if (keys.length <= o.have) return null;
  const plans = new Map<string, SandboxPlan>();
  const planOf = (code: string) => {
    let p = plans.get(code);
    if (!p) plans.set(code, (p = clonePlan(o.start(code))));
    return p;
  };
  const move = (key: string, dir: 1 | -1) => {
    for (const [code, counts] of o.load.get(key) ?? []) {
      const p = planOf(code);
      for (const k of KEYS) {
        p[k].attend -= dir * counts[k];
        p[k].skip += dir * counts[k];
      }
    }
  };
  const fits = (key: string) => {
    move(key, 1);
    let good = true;
    for (const code of o.load.get(key)?.keys() ?? []) if (!o.ok(code, planOf(code))) good = false;
    move(key, -1);
    return good;
  };
  let best: string[] | null = null;
  let bestCount = o.have;
  let nodes = 0;
  const chosen: string[] = [];
  const dfs = (i: number) => {
    if (++nodes > SEARCH_NODES) return;
    if (chosen.length > bestCount) {
      bestCount = chosen.length;
      best = [...chosen];
    }
    if (i >= keys.length) return;
    // Bound: even taking every remaining day that still fits on its own can't beat the best.
    let open = 0;
    for (let j = i; j < keys.length; j++) if (fits(keys[j])) open++;
    if (chosen.length + open <= bestCount) return;
    const key = keys[i];
    if (fits(key)) {
      move(key, 1);
      chosen.push(key);
      dfs(i + 1);
      chosen.pop();
      move(key, -1);
    }
    dfs(i + 1);
  };
  dfs(0);
  return best ? (best as string[]).sort() : null;
}

/**
 * The Forecast marks that apply a bunk plan: the days it skips absent, holidays kept, and every
 * class the planner left out because it was marked not taken kept not taken, so the forecast
 * shows exactly the figures the plan promised. Other per-class picks (a class marked absent on
 * its own) are planned afresh, like the days marked absent before.
 *
 * `slotsOf(key)` lists that day's classes still to come, by slot; a skipped day with some of
 * them not taken keeps them so, its other classes absent.
 */
export function applyBunkPlan(opts: {
  marks: Readonly<Record<string, 'absent' | 'holiday'>>;
  byClass: Readonly<Record<string, Readonly<Record<string, 'absent' | 'off'>>>>;
  skip: readonly string[];
  slotsOf: (key: string) => readonly string[];
}): { marks: Record<string, 'absent' | 'holiday'>; byClass: Record<string, Record<string, 'absent' | 'off'>> } {
  const marks: Record<string, 'absent' | 'holiday'> = {};
  for (const [k, v] of Object.entries(opts.marks)) if (v === 'holiday') marks[k] = 'holiday';
  const byClass: Record<string, Record<string, 'absent' | 'off'>> = {};
  for (const [k, slots] of Object.entries(opts.byClass)) {
    if (marks[k] === 'holiday') continue;
    const off = Object.fromEntries(Object.entries(slots).filter(([, v]) => v === 'off')) as Record<string, 'off'>;
    if (Object.keys(off).length > 0) byClass[k] = off;
  }
  for (const k of opts.skip) {
    const off = byClass[k];
    if (!off) {
      marks[k] = 'absent';
      continue;
    }
    // Some of the day's classes weren't taken: the rest are the ones skipped.
    const day: Record<string, 'absent' | 'off'> = { ...off };
    for (const slot of opts.slotsOf(k)) if (day[slot] !== 'off') day[slot] = 'absent';
    byClass[k] = day;
  }
  return { marks, byClass };
}
