/**
 * Class timings (lib/timings.ts): what is stored, where a period's time comes from, and
 * what Settings shows for each period.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTimings, cleanTimings, erpTimesOf, hhmm, knownTimingsFor, periodCount, timingRows, timingsFor } from '../lib/timings';
import { clockOf, startOf } from '../lib/insights';
import type { TimetableDay } from '../lib/erp/parsers';
import type { ProgramInfo } from '../lib/program';

const slot = (n: number, code: string, start = '', end = ''): TimetableDay['periods'][number] => ({
  period: `P${n}`, start, end, subjectCode: code, subjectTitle: '', room: 'H102', faculty: '', type: 'L',
});
const y25: ProgramInfo = { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: null };

test('times are kept as 24-hour HH:MM', () => {
  assert.equal(hhmm('8:10'), '08:10');
  assert.equal(hhmm(' 13:20 '), '13:20');
  assert.equal(hhmm('24:00'), null);
  assert.equal(hhmm('9:7'), null);
  assert.equal(hhmm(9), null);
});

test('stored timings: one per period, starting before they end, in order', () => {
  assert.deepEqual(
    cleanTimings([
      { period: 3, start: '10:00', end: '10:50' },
      { period: '1', start: '8:10', end: '9:00' },
      { period: 2, start: '09:50', end: '09:00' },
      { period: 0, start: '07:00', end: '08:00' },
      { period: 17, start: '07:00', end: '08:00' },
      { period: 3, start: '10:05', end: '10:55' },
      null,
      'P4',
    ]),
    [
      { period: 1, start: '08:10', end: '09:00' },
      { period: 3, start: '10:05', end: '10:55' },
    ],
  );
  assert.deepEqual(cleanTimings('nope'), []);
});

test('the bell schedule applies to the Y25 B.Tech PBL batch only', () => {
  assert.equal(knownTimingsFor(y25)?.length, 9);
  assert.equal(knownTimingsFor({ ...y25, batch: '26' }), null);
  assert.equal(knownTimingsFor(null), null);
  assert.deepEqual(timingsFor(null, y25).source, 'programme');
  assert.deepEqual(timingsFor(null, y25).programme, 'Y25 B.Tech PBL');
  assert.deepEqual(timingsFor(null, null).source, 'none');
  assert.deepEqual(timingsFor([{ period: 1, start: '08:00', end: '08:50' }], null).source, 'saved');
});

test('a period’s time: the saved one, else the ERP’s, else the programme’s, else none', () => {
  const tt: TimetableDay[] = [{ day: 'Mon', periods: [slot(1, 'A'), slot(2, 'B', '9:30', '10:20'), slot(7, 'C'), { ...slot(4, 'D'), period: 'Lab' }] }];
  const saved = [{ period: 1, start: '08:00', end: '08:50' }];
  const [mine] = applyTimings(tt, timingsFor(saved, y25));
  assert.deepEqual(mine.periods.map((p) => [p.start, p.end]), [
    ['08:00', '08:50'], // saved wins
    ['9:30', '10:20'], // the ERP's printed time over the programme's 9:00
    ['13:20', '14:10'], // the programme's
    ['', ''], // no number: nothing to go by
  ]);
  assert.equal(clockOf(startOf(mine.periods[2])), '1:20 pm');
  // Saved also wins over what the ERP prints.
  const [over] = applyTimings(tt, timingsFor([{ period: 2, start: '09:40', end: '10:30' }], null));
  assert.deepEqual([over.periods[1].start, over.periods[0].start], ['09:40', '']);
  // Nobody knows: the timetable comes back as it was.
  assert.equal(applyTimings(tt, timingsFor(null, null)), tt);
});

test('Settings rows: as many periods as the timetable has, each prefilled from where its time comes', () => {
  const tt: TimetableDay[] = [
    { day: 'Mon', periods: [slot(1, 'A'), slot(3, 'B', '1:40', '2:30')] },
    { day: 'Tue', periods: [slot(5, 'C')] },
  ];
  assert.equal(periodCount(tt), 5);
  assert.deepEqual([...erpTimesOf(tt).entries()], [[3, { start: '13:40', end: '14:30' }]], 'the ERP’s afternoon on a 24-hour clock');
  const rows = timingRows(5, tt, timingsFor([{ period: 1, start: '08:00', end: '08:50' }], null));
  assert.deepEqual(rows, [
    { period: 1, start: '08:00', end: '08:50', from: 'saved' },
    { period: 2, start: '', end: '', from: null },
    { period: 3, start: '13:40', end: '14:30', from: 'erp' },
    { period: 4, start: '', end: '', from: null },
    { period: 5, start: '', end: '', from: null },
  ]);
  const y25rows = timingRows(5, tt, timingsFor(null, y25));
  assert.deepEqual(y25rows.map((r) => r.from), ['programme', 'programme', 'erp', 'programme', 'programme']);
  assert.equal(periodCount([]), 0);
});
