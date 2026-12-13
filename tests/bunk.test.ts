/**
 * Estimate bunk days (lib/bunk.ts): the most whole days to skip while every course
 * still finishes at or above the target, by the ERP's own rounding.
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBunkDays, type BunkDayInput } from '../lib/bunk';
import { DEFAULT_WEIGHTS, sandboxPct, emptyPlan, type SubjectAttendance } from '../lib/math';

const course = (code: string, L: [number, number], S: [number, number] = [0, 0]): SubjectAttendance => ({
  code,
  title: code,
  components: {
    L: { conducted: L[0], attended: L[1] },
    T: { conducted: 0, attended: 0 },
    P: { conducted: 0, attended: 0 },
    S: { conducted: S[0], attended: S[1] },
  },
});
const day = (key: string, ...codes: string[]): BunkDayInput => ({ key, periods: codes.map((code) => ({ code, type: 'L' as const })) });
const run = (subjects: SubjectAttendance[], days: BunkDayInput[], target: number) =>
  planBunkDays({ subjects, weights: DEFAULT_WEIGHTS, tcbrOf: () => undefined, target, days });

test('one course: as many days as the rounded figure allows, and not one more', () => {
  // 17 of 20 now; ten lectures left. Attend them all: 27 of 30 (90%).
  const days = Array.from({ length: 10 }, (_, i) => day(`2026-12-${String(14 + i).padStart(2, '0')}`, 'X'));
  const r = run([course('X', [20, 17])], days, 75);
  // 23 of 30 is 76.7, shown 77; 22 of 30 is 73.3, shown 74.
  assert.equal(r.skip.length, 4);
  assert.equal(r.final.X, 77);
  assert.equal(r.best.X, 90);
  assert.deepEqual(r.short, []);
  assert.deepEqual(r.tightest, ['X']);
  // Equal days: the later ones first, so the cushion comes before it is spent.
  assert.deepEqual(r.skip, ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
});

test('the course with room pays for the days off before the tight one does', () => {
  // A has plenty of room; B sits right on the line. Days of A alone go first.
  const subjects = [course('A', [20, 20]), course('B', [20, 17])];
  const days = [day('2026-12-14', 'B'), day('2026-12-15', 'A'), day('2026-12-16', 'A'), day('2026-12-17', 'A', 'B')];
  const r = run(subjects, days, 85);
  assert.ok(r.skip.includes('2026-12-15') && r.skip.includes('2026-12-16'));
  for (const s of subjects) assert.ok((r.final[s.code] ?? 0) >= 85, `${s.code} ends at ${r.final[s.code]}`);
  // Every answer holds when checked against the ERP's formula directly.
  const plan = emptyPlan();
  for (const d of days) {
    if (!d.periods.some((p) => p.code === 'B')) continue;
    plan.L[r.skip.includes(d.key) ? 'skip' : 'attend'] += 1;
  }
  assert.equal(sandboxPct(subjects[1], DEFAULT_WEIGHTS, plan), r.final.B);
});

test('a course that can’t reach the target even attending everything keeps every one of its days', () => {
  const subjects = [course('LOW', [20, 10]), course('OK', [20, 20])];
  const days = [day('2026-12-14', 'LOW'), day('2026-12-15', 'OK'), day('2026-12-16', 'LOW', 'OK')];
  const r = run(subjects, days, 85);
  assert.deepEqual(r.short, ['LOW']);
  assert.deepEqual(r.skip, ['2026-12-15'], 'only the day without it');
});

test('weights count: a skilling-heavy day costs a quarter of a lecture day', () => {
  const subjects = [course('W', [20, 18], [40, 36])];
  const days: BunkDayInput[] = [
    { key: '2026-12-14', periods: [{ code: 'W', type: 'L' }] },
    { key: '2026-12-15', periods: [{ code: 'W', type: 'S' }] },
  ];
  const r = run(subjects, days, 89);
  // Lecture day: 19/21 L + 37/41 S; skipping the skilling day hurts less, so it goes first.
  assert.deepEqual(r.skip.slice(0, 1), ['2026-12-15']);
});

test('no class days in the window: nothing to skip, nothing broken', () => {
  const r = run([course('X', [10, 9])], [], 85);
  assert.deepEqual(r.skip, []);
  assert.equal(r.classDays, 0);
  assert.equal(r.final.X, 90);
});

test('the days not on the list are the days to go, each with the courses that need it', () => {
  const subjects = [course('A', [20, 20]), course('B', [20, 17])];
  const days = [day('2026-12-14', 'B'), day('2026-12-15', 'A'), day('2026-12-16', 'A'), day('2026-12-17', 'A', 'B')];
  const r = run(subjects, days, 85);
  assert.equal(r.skip.length + r.attend.length, r.classDays);
  for (const a of r.attend) {
    assert.ok(!r.skip.includes(a.key));
    assert.ok(a.need.length > 0, `${a.key} says who needs it`);
  }
  assert.deepEqual(r.attend.map((a) => a.key), [...r.attend.map((a) => a.key)].sort());
});
