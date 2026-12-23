import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksOf, budgetShort, periodRows } from '../lib/timetable-week';
import type { TimetablePeriod } from '../lib/erp/parsers';
import type { CourseSummary } from '../lib/insights';

const p = (n: number, code: string, over: Partial<TimetablePeriod> = {}): TimetablePeriod => ({
  period: `P${n}`,
  start: '',
  end: '',
  subjectCode: code,
  subjectTitle: code,
  room: 'C-301',
  faculty: '',
  type: 'L',
  ...over,
});

test('back-to-back periods of one class in one room are one block; anything else starts a new one', () => {
  const blocks = blocksOf('Tue', [
    p(3, 'B'),
    p(1, 'A'),
    p(2, 'A'),
    p(4, 'B', { room: 'Lab-4' }),
    p(5, 'B', { room: 'Lab-4', type: 'P' }),
    p(7, 'B', { room: 'Lab-4', type: 'P' }),
  ]);
  assert.deepEqual(
    blocks.map((b) => [b.code, b.from, b.to, b.room, b.type, b.periods.length]),
    [
      ['A', 1, 2, 'C-301', 'L', 2],
      ['B', 3, 3, 'C-301', 'L', 1],
      ['B', 4, 4, 'Lab-4', 'L', 1],
      ['B', 5, 5, 'Lab-4', 'P', 1],
      ['B', 7, 7, 'Lab-4', 'P', 1],
    ],
  );
  assert.ok(blocks.every((b) => b.day === 'Tue'));
  assert.deepEqual(blocksOf('Wed', []), []);
});

test('the week’s rows: every period number once, a gap where numbers skip, a timed period preferred', () => {
  const rows = periodRows([p(2, 'A'), p(1, 'A'), p(2, 'B', { start: '09:50' }), p(5, 'C'), p(1, 'C')]);
  assert.deepEqual(
    rows.map((r) => (r.kind === 'gap' ? `gap after ${r.after}` : `${r.n}:${r.sample.subjectCode}`)),
    ['1:A', '2:B', 'gap after 2', '5:C'],
  );
  assert.deepEqual(periodRows([]), []);
});

const summary = (basis: number | null, target: number, budgets: { spare?: number; needed?: number }[]) =>
  ({ basis, target, components: budgets.map((budget) => ({ budget })) }) as unknown as CourseSummary;

test('a course’s budget in two words', () => {
  assert.equal(budgetShort(undefined), null);
  assert.equal(budgetShort(summary(null, 85, [])), null);
  assert.equal(budgetShort(summary(90, 85, [{ spare: 2 }, { spare: 5 }, {}])), '5 to spare');
  assert.equal(budgetShort(summary(85, 85, [{ spare: 0 }])), 'none to spare');
  assert.equal(budgetShort(summary(80, 85, [{ needed: 9 }, { needed: 4 }, { needed: 0 }])), 'attend 4');
  assert.equal(budgetShort(summary(40, 85, [{ needed: Infinity }])), 'out of reach');
});

// Integration (P0-05 ported into the extracted module): the timetable's blocks split at a break.
test('consecutive period numbers of one class across a lunch break are two blocks', () => {
  const blocks = blocksOf('Mon', [
    p(4, 'A', { start: '11:00', end: '11:50' }),
    p(5, 'A', { start: '12:40', end: '13:30' }),
    p(6, 'A', { start: '13:30', end: '14:20' }),
  ]);
  assert.deepEqual(
    blocks.map((b) => [b.code, b.from, b.to, b.periods.length]),
    [
      ['A', 4, 4, 1],
      ['A', 5, 6, 2],
    ],
  );
  // A timed period never runs on from an untimed one.
  assert.equal(blocksOf('Mon', [p(1, 'A'), p(2, 'A', { start: '09:00', end: '09:50' })]).length, 2);
});

test('on a Sunday the week ahead is shown, unless the timetable teaches on Sundays', async () => {
  const { weekDates } = await import('../components/timetable-views');
  const sunday = new Date(2026, 11, 20, 10);
  assert.equal(weekDates(sunday).get('Mon')!.getDate(), 21, 'nothing today: next week');
  const teaching = weekDates(sunday, true);
  assert.equal(teaching.get('Sun')!.getDate(), 20, 'today keeps its own date');
  assert.equal(teaching.get('Mon')!.getDate(), 14);
  assert.equal(weekDates(new Date(2026, 11, 23), true).get('Sun')!.getDate(), 27);
});
