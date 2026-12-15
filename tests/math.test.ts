/** Attendance maths: rounding, budgets, calculator. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ceilPct,
  cutPct,
  pctText,
  componentBudget,
  courseTcbr,
  DEFAULT_TARGET,
  DEFAULT_WEIGHTS,
  emptyPlan,
  exactPctOf,
  fmtPct,
  overallPct,
  sandboxExact,
  sandboxPct,
  simpleAttendance,
  statusOf,
  STATUS_AT,
  STATUS_LABEL,
  weightedExact,
  weightedPct,
  type ComponentKey,
  type SubjectAttendance,
} from '../lib/math';

const W = DEFAULT_WEIGHTS;
const subj = (c: Partial<Record<ComponentKey, [number, number]>>): SubjectAttendance => ({
  code: 'X',
  title: 'X',
  components: {
    L: { attended: c.L?.[0] ?? 0, conducted: c.L?.[1] ?? 0 },
    T: { attended: c.T?.[0] ?? 0, conducted: c.T?.[1] ?? 0 },
    P: { attended: c.P?.[0] ?? 0, conducted: c.P?.[1] ?? 0 },
    S: { attended: c.S?.[0] ?? 0, conducted: c.S?.[1] ?? 0 },
  },
});

test('ceilPct rounds up without floating-point drift', () => {
  assert.equal(ceilPct(7, 100), 7); // 0.07 * 100 = 7.000000000000001 in floats
  assert.equal(ceilPct(14, 200), 7);
  assert.equal(ceilPct(17, 20), 85);
  assert.equal(ceilPct(1, 3), 34);
  assert.equal(ceilPct(0, 5), 0);
  assert.equal(ceilPct(5, 5), 100);
});

test('weighted percentage uses L100 T100 P50 S25 and rounds up', () => {
  // 34*100 + 10*100 + 18*50 = 5300 over 40*100 + 12*100 + 22*50 = 6300 → 84.13 → 85
  assert.equal(weightedPct(subj({ L: [34, 40], T: [10, 12], P: [18, 22] }), W), 85);
  assert.equal(weightedPct(subj({ S: [14, 16] }), W), 88);
  assert.equal(weightedPct(subj({}), W), null);
});

test('late-joiner fix removes classes held before registration', () => {
  const s = subj({ L: [20, 30] });
  const tcbr = courseTcbr('X', { enabled: true, perCourse: { X: 6 } });
  assert.deepEqual(tcbr, { L: 6, T: 6, P: 6, S: 6 });
  assert.equal(weightedPct(s, W, tcbr), 84); // 20 / 24
  assert.equal(courseTcbr('X', { enabled: false, perCourse: { X: 6 } }), undefined);
});

test('what-if: attending adds to both counts, skipping only to conducted', () => {
  const s = subj({ L: [29, 38] });
  const plan = emptyPlan();
  plan.L.attend = 4;
  assert.equal(sandboxPct(s, W, plan), ceilPct(33, 42));
  plan.L.skip = 2;
  assert.equal(sandboxPct(s, W, plan), ceilPct(33, 44));
});

test('budgets always agree with the displayed percentage (property check)', () => {
  let seed = 42;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let i = 0; i < 400; i++) {
    const comps: Partial<Record<ComponentKey, [number, number]>> = {};
    for (const k of ['L', 'T', 'P', 'S'] as ComponentKey[]) {
      if (rand(3) === 0) continue;
      const cond = 1 + rand(45);
      comps[k] = [rand(cond + 1), cond];
    }
    const s = subj(comps);
    for (const target of [75, 85]) {
      for (const k of Object.keys(comps) as ComponentKey[]) {
        const b = componentBudget(s, W, target, k);
        assert.ok(b, 'component with classes has a budget');
        const at = (attend: number, skip: number) => {
          const plan = emptyPlan();
          plan[k] = { attend, skip };
          return sandboxPct(s, W, plan)!;
        };
        if (b.spare > 0) {
          assert.ok(at(0, b.spare) >= target, `after ${b.spare} skips still ≥ ${target}`);
        }
        if (weightedPct(s, W)! >= target) {
          assert.equal(b.needed, 0);
          assert.ok(at(0, b.spare + 1) < target, `one more skip than spare drops below ${target}`);
        } else if (Number.isFinite(b.needed)) {
          assert.ok(at(b.needed, 0) >= target, `${b.needed} attends reach ${target}`);
          assert.ok(at(b.needed - 1, 0) < target, `${b.needed - 1} attends don't`);
        }
      }
    }
  }
});

test('budget is null for a class type the course doesn’t have', () => {
  assert.equal(componentBudget(subj({ L: [30, 34] }), W, 85, 'P'), null);
});

test('overall percentage pools weighted counts across courses', () => {
  const a = subj({ L: [30, 40] });
  const b = subj({ L: [40, 40] });
  assert.equal(overallPct([a, b], W, () => undefined), ceilPct(70, 80));
  assert.equal(overallPct([], W, () => undefined), null);
});

test('the one target is 85% unless it is switched, and every budget follows it', () => {
  assert.equal(DEFAULT_TARGET, 85);
  const s = subj({ L: [29, 38] });
  // 77%: one skip from the 85% line needs 3 more lectures...
  const at85 = componentBudget(s, W, 85, 'L')!;
  assert.ok(at85.needed > 0);
  assert.equal(sandboxPct(s, W, { ...emptyPlan(), L: { attend: at85.needed, skip: 0 } })! >= 85, true);
  // ...and against 75% the course already holds, with a skip to spare.
  const at75 = componentBudget(s, W, 75, 'L')!;
  assert.equal(at75.needed, 0);
  assert.ok(at75.spare >= 1);
});

test('college status bands: 85 safe, 75 condonation, 65 medical, under 65 detained', () => {
  assert.equal(statusOf(100), 'safe');
  assert.equal(statusOf(85), 'safe');
  assert.equal(statusOf(84), 'condonation');
  assert.equal(statusOf(75), 'condonation');
  assert.equal(statusOf(74), 'medical');
  assert.equal(statusOf(65), 'medical');
  assert.equal(statusOf(64), 'detained');
  assert.equal(statusOf(0), 'detained');
  assert.equal(statusOf(null), null);
  assert.deepEqual(STATUS_AT, { safe: 85, condonation: 75, medical: 65 });
  assert.equal(STATUS_LABEL.medical, 'MEDICAL CERT + CONDONATION');
});

test('calculator: attended / total against 85%', () => {
  // 33/39 = 84.6% → the ERP shows 85%; one more miss shows 83%.
  assert.deepEqual(simpleAttendance(33, 39, 85), { shown: 85, exact: 84.62, spare: 0, needed: 0 });
  const low = simpleAttendance(25, 36, 85)!;
  assert.equal(low.shown, 70);
  assert.ok(ceilPct(25 + low.needed, 36 + low.needed) >= 85);
  assert.ok(ceilPct(25 + low.needed - 1, 36 + low.needed - 1) < 85);
  const high = simpleAttendance(38, 40, 85)!;
  assert.ok(ceilPct(38, 40 + high.spare) >= 85 && ceilPct(38, 41 + high.spare) < 85);
  assert.equal(simpleAttendance(5, 4, 85), null);
  assert.equal(simpleAttendance(1.5, 4, 85), null);
  assert.equal(simpleAttendance(0, 0, 85), null);
});

test('what-if: planned classes of a type that has not been held yet still count', () => {
  // Lectures so far, no practicals yet: planning two missed practicals must lower the figure.
  const s: SubjectAttendance = {
    code: 'X',
    title: 'X',
    components: {
      L: { attended: 10, conducted: 10 },
      T: { attended: 0, conducted: 0 },
      P: { attended: 0, conducted: 0 },
      S: { attended: 0, conducted: 0 },
    },
  };
  assert.equal(weightedPct(s, DEFAULT_WEIGHTS), 100);
  const plan = emptyPlan();
  plan.P.skip = 2;
  // (10 × 100) / (10 × 100 + 2 × 50) = 90.9…, rounded up.
  assert.equal(sandboxPct(s, DEFAULT_WEIGHTS, plan), 91);
  // Nothing planned for it: an unheld component still doesn't count.
  assert.equal(sandboxPct(s, DEFAULT_WEIGHTS, emptyPlan()), 100);
});

test('exact percentages: two decimals, cut not rounded, never past the ERP figure', () => {
  assert.equal(exactPctOf(11, 13), 84.61); // 84.615… cut, not 84.62
  assert.equal(exactPctOf(2, 3), 66.66); // 66.666… cut, not 66.67
  assert.equal(exactPctOf(17, 20), 85); // exact values stay exact
  assert.equal(exactPctOf(1, 3), 33.33);
  assert.equal(exactPctOf(0, 7), 0);
  assert.ok(!Object.is(exactPctOf(0, 7), -0));
  assert.equal(exactPctOf(7, 7), 100);
  assert.equal(exactPctOf(3, 0), 0);
  // 0.29 * 100 is 28.999999999999996 in floating point: must still read 29.
  assert.equal(exactPctOf(29, 100), 29);
  assert.equal(exactPctOf(57, 100), 57);
  // Every a/t up to 200: the exact figure never exceeds the true value, is within 0.01 of it,
  // and never exceeds the ERP's rounded-up figure.
  for (let t = 1; t <= 200; t++) {
    for (let a = 0; a <= t; a++) {
      const v = exactPctOf(a, t);
      const truth = (a * 100) / t;
      assert.ok(v <= truth + 1e-9 && truth - v < 0.01 + 1e-9, `${a}/${t} → ${v}`);
      assert.ok(v <= ceilPct(a, t), `${a}/${t}`);
      assert.equal(Math.round(v * 100), v * 100 > 0 ? Math.round(v * 100) : 0);
    }
  }
});

test('exact percentages: weighted like the ERP figure, plans included', () => {
  const s = subj({ L: [34, 40], T: [10, 12], P: [18, 22] });
  const erp = weightedPct(s, W)!;
  const exact = weightedExact(s, W)!;
  assert.equal(erp, 85);
  assert.ok(exact <= erp && erp - exact < 1, `${exact}`);
  assert.equal(weightedExact(subj({}), W), null);
  // A plan moves the exact figure the same way it moves the ERP one.
  const plan = emptyPlan();
  plan.L.skip = 3;
  assert.ok(sandboxExact(s, W, plan)! < exact);
  assert.ok(Math.ceil(sandboxExact(s, W, plan)! - 1e-9) <= sandboxPct(s, W, plan)!);
  assert.equal(sandboxExact(s, W, emptyPlan()), exact);
});

test('fmtPct prints two decimals only when asked', () => {
  assert.equal(fmtPct(84.6), '85%');
  assert.equal(fmtPct(84.6, true), '84.60%');
  assert.equal(fmtPct(null, true), '—');
});

test('exact percentages at one or two decimals: cut, never rounded', () => {
  assert.equal(cutPct(84.99, 1), 84.9);
  assert.equal(cutPct(84.99, 2), 84.99);
  assert.equal(cutPct(85, 1), 85);
  assert.equal(cutPct(70.73, 0), 70);
  // 0.1 steps that floats can't hold exactly still land on the figure shown.
  assert.equal(cutPct(84.3, 1), 84.3);
  assert.equal(cutPct(0.05, 1), 0);
  assert.equal(pctText(84.99, 1), '84.9');
  assert.equal(pctText(84.9, 2), '84.90');
  assert.equal(pctText(85, 0), '85');
});
