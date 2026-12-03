/** Holidays, room changes and the ERP password seal: pure code, no database. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanHolidays,
  cleanRoomChanges,
  current,
  dayOf,
  daysBetween,
  holidayDays,
  holidayOn,
  isDay,
  MAX_HOLIDAYS,
  MAX_SPAN_DAYS,
  roomOn,
  type Holiday,
  type RoomChange,
} from '../lib/prefs';
import { agendaOf, nextClassOf, whenLabel } from '../lib/insights';
import type { TimetableDay } from '../lib/erp/parsers';

test('isDay accepts real calendar days only', () => {
  assert.equal(isDay('2026-12-25'), true);
  assert.equal(isDay('2028-02-29'), true);
  assert.equal(isDay('2026-02-29'), false);
  assert.equal(isDay('2026-13-01'), false);
  assert.equal(isDay('2026-1-01'), false);
  assert.equal(isDay(20261225), false);
  assert.equal(isDay(null), false);
  assert.equal(daysBetween('2026-12-30', '2027-01-02'), 3);
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2, 'no DST drift');
  assert.equal(dayOf(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});

test('holidays are cleaned: invalid dropped, sorted, deduped, capped', () => {
  const list = cleanHolidays([
    { id: 'b', from: '2026-12-25', to: '2026-12-25', name: '  Christmas  ' },
    { id: 'a', from: '2026-10-20', to: '2026-10-22', name: 'Diwali <b>' },
    { id: 'dup', from: '2026-12-25', to: '', name: 'christmas' },
    { from: '2026-11-31', to: '2026-12-01', name: 'bad day' },
    { from: '2026-12-10', to: '2026-12-09', name: 'backwards' },
    { from: '2026-01-01', to: '2026-12-31', name: 'too long' },
    'junk',
    null,
  ]);
  assert.deepEqual(
    list.map((h) => [h.id, h.from, h.to, h.name]),
    [
      ['a', '2026-10-20', '2026-10-22', 'Diwali b'],
      ['b', '2026-12-25', '2026-12-25', 'Christmas'],
    ],
  );
  assert.deepEqual(cleanHolidays('nope'), []);
  const many = Array.from({ length: MAX_HOLIDAYS + 5 }, (_, i) => ({ from: dayOf(new Date(2026, 0, 1 + i)), name: `h${i}` }));
  const kept = cleanHolidays(many);
  assert.equal(kept.length, MAX_HOLIDAYS);
  assert.equal(kept[kept.length - 1].name, `h${MAX_HOLIDAYS + 4}`, 'the newest are kept');
  assert.ok(kept.every((h) => /^[A-Za-z0-9_-]{1,24}$/.test(h.id)), 'every entry gets an id');
  const span = cleanHolidays([{ from: '2026-05-01', to: dayOf(new Date(2026, 4, 1 + MAX_SPAN_DAYS)) }]);
  assert.equal(span.length, 1, 'exactly the longest span is allowed');
});

test('holidayOn, holidayDays and current', () => {
  const hs: Holiday[] = [
    { id: '1', from: '2026-10-20', to: '2026-10-22', name: 'Diwali' },
    { id: '2', from: '2026-12-25', to: '2026-12-25', name: '' },
  ];
  assert.equal(holidayOn(hs, '2026-10-19'), null);
  assert.equal(holidayOn(hs, '2026-10-20')?.name, 'Diwali');
  assert.equal(holidayOn(hs, '2026-10-22')?.name, 'Diwali');
  assert.equal(holidayOn(hs, '2026-10-23'), null);
  assert.equal(holidayOn(null, '2026-10-20'), null);
  assert.equal(holidayDays(hs[0]), 3);
  assert.equal(holidayDays(hs[1]), 1);
  assert.deepEqual(current(hs, '2026-10-22').map((h) => h.id), ['1', '2']);
  assert.deepEqual(current(hs, '2026-10-23').map((h) => h.id), ['2']);
});

test('room changes are cleaned and the narrowest, newest one wins', () => {
  const list = cleanRoomChanges([
    { id: 'all', code: '25cs2205e', type: null, room: 'C-101', from: '2026-12-01', to: '2026-12-31' },
    { id: 'lab', code: '25CS2205E', type: 'P', room: 'Lab-9', from: '2026-12-01', to: '2026-12-10' },
    { id: 'late', code: '25CS2205E', type: null, room: 'C-202', from: '2026-12-15', to: '2026-12-20' },
    { code: '25CS2205E', type: 'X', room: 'R-1', from: '2026-12-01', to: '2026-12-02' },
    { code: 'bad code!', room: 'R-1', from: '2026-12-01' },
    { code: '25CS2205E', room: '   ', from: '2026-12-01' },
  ]);
  assert.equal(list.length, 4);
  assert.equal(list[0].code, '25CS2205E', 'codes are uppercased');
  assert.equal(list.find((r) => r.room === 'R-1')?.type, null, 'an unknown type moves the whole course');
  const rc: RoomChange[] = list.filter((r) => r.room !== 'R-1');
  assert.deepEqual(roomOn(rc, '2026-11-30', '25CS2205E', 'L', 'C-301'), { room: 'C-301', moved: false });
  assert.deepEqual(roomOn(rc, '2026-12-05', '25CS2205E', 'L', 'C-301'), { room: 'C-101', moved: true });
  assert.deepEqual(roomOn(rc, '2026-12-05', '25cs2205e', 'P', 'Lab-4'), { room: 'Lab-9', moved: true });
  assert.deepEqual(roomOn(rc, '2026-12-16', '25CS2205E', 'L', 'C-301'), { room: 'C-202', moved: true });
  assert.deepEqual(roomOn(rc, '2026-12-05', 'OTHER', 'L', 'C-301'), { room: 'C-301', moved: false });
  assert.deepEqual(roomOn(null, '2026-12-05', '25CS2205E', 'L', ''), { room: '', moved: false });
});

const tt: TimetableDay[] = [
  { day: 'Mon', periods: [{ period: 'P1', start: '09:00', end: '09:50', subjectCode: 'A', subjectTitle: '', room: 'C-1', faculty: '', type: 'L' }] },
  { day: 'Wed', periods: [{ period: 'P2', start: '09:50', end: '10:40', subjectCode: 'B', subjectTitle: '', room: 'C-2', faculty: '', type: 'L' }] },
];

test('Up next and Next class skip saved holidays, even a long break', () => {
  const sunday = new Date(2026, 11, 6, 12, 0); // Sun 6 Dec 2026
  const hs: Holiday[] = [{ id: 'x', from: '2026-12-07', to: '2026-12-09', name: '' }];
  const off = (d: Date) => holidayOn(hs, dayOf(d)) != null;
  assert.equal(nextClassOf('A', tt, sunday)!.inDays, 1);
  const a = nextClassOf('A', tt, sunday, off)!;
  assert.equal(a.inDays, 8, 'Monday is off, so the Monday after');
  assert.equal(whenLabel(a), 'on Mon, in 8 days at 9:00 am');
  assert.equal(agendaOf(tt, sunday, off)!.day, 'Mon');
  assert.equal(agendaOf(tt, sunday, off)!.inDays, 8, 'Mon and Wed are both off this week');

  // A once-a-week class whose day is a holiday is next seen the week after, however the days fall.
  const thursday = new Date(2026, 11, 3, 18, 0); // Thu 3 Dec, after classes
  const wedOff = (d: Date) => holidayOn([{ id: 'w', from: '2026-12-04', to: '2026-12-09', name: '' }], dayOf(d)) != null;
  const b = nextClassOf('B', tt, thursday, wedOff)!;
  assert.equal(b.inDays, 13, 'Wed 9 Dec is off, so Wed 16 Dec');
  assert.equal(whenLabel(b), 'on Wed, in 13 days at 9:50 am');

  const breakOf = (days: number): Holiday[] => [{ id: 'b', from: '2026-12-07', to: dayOf(new Date(2026, 11, 7 + days - 1)), name: '' }];
  const longOff = (d: Date) => holidayOn(breakOf(40), dayOf(d)) != null;
  const after = nextClassOf('A', tt, sunday, longOff)!;
  assert.ok(after, 'a class after a 40-day break is still found');
  assert.equal(dayOf(new Date(2026, 11, 6 + after.inDays)), '2027-01-18');
  assert.equal(nextClassOf('Z', tt, sunday, longOff), null);
});
