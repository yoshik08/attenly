/**
 * Forecast's model (lib/forecast.ts): the marks kept on this device, the days a projection
 * covers, and what marked days and classes do to each course.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FORECAST_SAVE_PREFIX, dayPicks, loadSaved, markOf, projectPlans, saveMarks, slotOf, windowDays, without, type ClassMarks } from '../lib/forecast';
import type { TimetablePeriod } from '../lib/erp/parsers';
import type { Holiday } from '../lib/prefs';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};
beforeEach(() => store.clear());

const period = (subjectCode: string, n: number, type: TimetablePeriod['type'] = 'L'): TimetablePeriod => ({
  period: `P${n}`,
  start: '',
  end: '',
  subjectCode,
  subjectTitle: subjectCode,
  room: 'C-301',
  faculty: '',
  type,
});

test('saved marks: the key, the shape, and what is dropped on the way back', () => {
  assert.equal(FORECAST_SAVE_PREFIX, 'attenly:forecast:');
  const key = `${FORECAST_SAVE_PREFIX}2300031234`;
  store.set(
    key,
    JSON.stringify({
      marks: { '2026-12-01': 'absent', '2026-12-20': 'absent', '2026-12-21': 'holiday', '2026-12-22': 'present', nonsense: 'absent' },
      byClass: { '2026-12-01': { 'A|1': 'absent' }, '2026-12-23': { 'A|1': 'off', 'B|2': 'present' }, '2026-12-24': { 'A|1': 'present' } },
      horizon: '2026-12-31',
    }),
  );
  const s = loadSaved(key, '2026-12-18');
  assert.deepEqual(s.marks, { '2026-12-20': 'absent', '2026-12-21': 'holiday' }, 'days behind today and bad values go');
  assert.deepEqual(s.byClass, { '2026-12-23': { 'A|1': 'off' } }, 'a day left with no class marks goes');
  assert.equal(s.horizon, '2026-12-31');
  assert.deepEqual(loadSaved(key, '2027-01-01'), { marks: {}, byClass: {}, horizon: null });
  assert.deepEqual(loadSaved(null, '2026-12-18'), { marks: {}, byClass: {}, horizon: null });
  store.set(key, '{broken');
  assert.deepEqual(loadSaved(key, '2026-12-18'), { marks: {}, byClass: {}, horizon: null });
});

test('saving marks writes the same JSON as before, and nothing marked removes the entry', () => {
  const key = `${FORECAST_SAVE_PREFIX}A`;
  saveMarks(key, { marks: { '2026-12-20': 'absent' }, byClass: {}, horizon: null });
  assert.equal(store.get(key), '{"marks":{"2026-12-20":"absent"},"byClass":{},"horizon":null}');
  saveMarks(key, { marks: {}, byClass: {}, horizon: null });
  assert.equal(store.has(key), false);
});

test('the window: Sundays and saved holidays are fixed holidays, the rest as marked', () => {
  const holidays: Holiday[] = [{ id: 'h', from: '2026-12-25', to: '2026-12-25', name: 'Christmas' }];
  const days = windowDays({
    from: new Date(2026, 11, 18),
    to: new Date(2026, 11, 27),
    marks: { '2026-12-21': 'absent', '2026-12-25': 'absent' },
    holidays,
    sundayOff: true,
  });
  assert.equal(days.length, 10);
  assert.deepEqual(
    days.map((d) => [d.key, d.state, d.fixed]),
    [
      ['2026-12-18', 'present', false],
      ['2026-12-19', 'present', false],
      ['2026-12-20', 'holiday', true],
      ['2026-12-21', 'absent', false],
      ['2026-12-22', 'present', false],
      ['2026-12-23', 'present', false],
      ['2026-12-24', 'present', false],
      ['2026-12-25', 'holiday', true],
      ['2026-12-26', 'present', false],
      ['2026-12-27', 'holiday', true],
    ],
  );
  assert.equal(days[7].saved?.name, 'Christmas');
  assert.equal(
    windowDays({ from: new Date(2026, 11, 18), to: new Date(2026, 11, 20), marks: {}, holidays: [], sundayOff: false })[2].state,
    'present',
    'a timetable with Sunday classes',
  );
  assert.deepEqual(windowDays({ from: new Date(2026, 11, 18), to: new Date('nope'), marks: {}, holidays: [], sundayOff: true }), []);
});

test('the projection: present days attend, absent days skip, holidays and classes not taken count for neither', () => {
  const mon = [period('A', 1), period('B', 2, 'P'), period('A', 3, 'T')];
  const periodsOn = (d: Date) => (d.getDay() === 0 ? [] : mon);
  const days = windowDays({
    from: new Date(2026, 11, 21),
    to: new Date(2026, 11, 24),
    marks: { '2026-12-22': 'absent', '2026-12-23': 'holiday' },
    holidays: [],
    sundayOff: true,
  });
  const byClass: ClassMarks = { '2026-12-24': { [slotOf(mon[0])]: 'off', [slotOf(mon[1])]: 'absent' }, '2026-12-22': { [slotOf(mon[0])]: 'off' } };
  const plans = projectPlans(days, periodsOn, byClass);
  // 21 present: A L+T, B P. 22 absent (class marks ignored): A L+T skip, B P skip. 23 holiday. 24: A L off, A T present, B P absent.
  assert.deepEqual(plans.get('A'), { L: { attend: 1, skip: 1 }, T: { attend: 2, skip: 1 }, P: { attend: 0, skip: 0 }, S: { attend: 0, skip: 0 } });
  assert.deepEqual(plans.get('B'), { L: { attend: 0, skip: 0 }, T: { attend: 0, skip: 0 }, P: { attend: 1, skip: 2 }, S: { attend: 0, skip: 0 } });
  assert.equal(projectPlans([], periodsOn, {}).size, 0);
});

test('a class of a marked day', () => {
  const p = period('A', 4);
  const byClass: ClassMarks = { '2026-12-24': { 'A|4': 'off' } };
  assert.equal(markOf(byClass, '2026-12-24', 'present', p), 'off');
  assert.equal(markOf(byClass, '2026-12-24', 'absent', p), 'absent');
  assert.equal(markOf(byClass, '2026-12-24', 'holiday', p), 'off');
  assert.equal(markOf(byClass, '2026-12-25', 'present', p), 'present');
});

test("a day's panel: all absent is an absent day, none taken a holiday, only a mix is kept by class", () => {
  const list = [period('A', 1), period('B', 2)];
  assert.deepEqual(
    dayPicks(list, () => 'absent'),
    { whole: 'absent', own: { 'A|1': 'absent', 'B|2': 'absent' } },
  );
  assert.equal(dayPicks(list, () => 'off').whole, 'holiday');
  assert.deepEqual(
    dayPicks(list, () => 'present'),
    { whole: null, own: {} },
  );
  assert.deepEqual(
    dayPicks(list, (p) => (p.subjectCode === 'A' ? 'absent' : 'present')),
    { whole: null, own: { 'A|1': 'absent' } },
  );
  assert.deepEqual(
    dayPicks([], () => 'absent'),
    { whole: null, own: {} },
  );
});

test('without keeps the object when there is nothing to take out', () => {
  const rec = { a: 1 };
  assert.equal(without(rec, 'b'), rec);
  assert.deepEqual(without(rec, 'a'), {});
  assert.deepEqual(rec, { a: 1 });
});
