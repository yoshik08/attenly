import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, calendarClasses, defaultUntil, feedSpan, isDay, istToday, timetableIcs } from '../lib/ics';
import { courseFacts } from '../lib/course-facts';
import { courseFaculty, facultyOf } from '../lib/faculty';
import type { TimetableDay, TimetablePeriod } from '../lib/erp/parsers';
import type { CourseClass } from '../lib/erp/records-parse';
import { applyTimings, timingsFor } from '../lib/timings';

const P = (n: number, code: string, type: TimetablePeriod['type'], room = 'H-003', start = '', end = ''): TimetablePeriod => ({
  period: `P${n}`,
  start,
  end,
  subjectCode: code,
  subjectTitle: '',
  room,
  faculty: '',
  type,
});

// Real ERP shape: untimed periods, a two-period lab, and a P10 no one has a time for.
const RAW: TimetableDay[] = [
  { day: 'Mon', periods: [P(1, '24CS2201', 'L'), P(3, '24CS2201', 'P', 'Lab-4'), P(4, '24CS2201', 'P', 'Lab-4'), P(10, '24CS2203', 'L')] },
  { day: 'Wed', periods: [P(2, '24CS2202', 'T', 'C-301, Block 2', '9:00', '9:50')] },
];
// As a Y25 B.Tech PBL student's timetable reaches the calendar: the batch's bell schedule applied.
const TIMETABLE = applyTimings(RAW, timingsFor(null, { batch: '25', mode: 'pbl', branch: 'CSE', term: 'T05', trimester: 5, weeks: 12, source: null }));

test('calendar classes: back-to-back periods of one class are one event, untimed ones are counted out', () => {
  // A section with no class timings: only the period the ERP printed a time for goes in.
  const none = calendarClasses(RAW);
  assert.equal(none.untimed, 3);
  assert.deepEqual(none.classes.map((c) => [c.day, c.code, c.start]), [['Wed', '24CS2202', 9 * 60]]);
  const { classes, untimed } = calendarClasses(TIMETABLE);
  assert.equal(untimed, 1);
  assert.deepEqual(
    classes.map((c) => [c.day, c.code, c.type, c.from, c.to, c.start, c.end]),
    [
      ['Mon', '24CS2201', 'L', 1, 1, 8 * 60 + 10, 9 * 60],
      ['Mon', '24CS2201', 'P', 3, 4, 10 * 60, 11 * 60 + 40],
      ['Wed', '24CS2202', 'T', 2, 2, 9 * 60, 9 * 60 + 50],
    ],
  );
});

test('ics: weekly series in India time from the first matching day, through the end day', () => {
  // 2026-11-30 is a Monday; the Wednesday class starts 2 Dec.
  const { ics, events, untimed } = timetableIcs({
    timetable: TIMETABLE,
    titles: { '24CS2201': 'Design and Analysis of Algorithms', '24CS2202': 'Database Management Systems' },
    faculty: { '24CS2201': { L: 'Ravi Kumar', P: 'Sita Lakshmi' } },
    from: '2026-11-30',
    until: '2027-04-10',
    name: 'KL timetable (Attenly)',
    seed: 'g|9900000001',
    now: new Date('2026-11-30T06:00:00Z'),
    refreshHours: 6,
  });
  assert.equal(events, 3);
  assert.equal(untimed, 1);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'every line ends in CRLF');
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, `folded: ${line}`);
  const unfolded = ics.replace(/\r\n /g, '');
  assert.match(unfolded, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Kolkata\r\n/);
  assert.match(unfolded, /REFRESH-INTERVAL;VALUE=DURATION:PT6H/);
  assert.match(unfolded, /DTSTART;TZID=Asia\/Kolkata:20261130T081000\r\nDTEND;TZID=Asia\/Kolkata:20261130T090000\r\n/);
  assert.match(unfolded, /DTSTART;TZID=Asia\/Kolkata:20261130T100000\r\nDTEND;TZID=Asia\/Kolkata:20261130T114000\r\n/);
  assert.match(unfolded, /DTSTART;TZID=Asia\/Kolkata:20261202T090000\r\n/);
  // UNTIL is the end of 10 April in India, in UTC.
  assert.equal(unfolded.match(/RRULE:FREQ=WEEKLY;UNTIL=20270410T182959Z/g)?.length, 3);
  assert.match(unfolded, /SUMMARY:Design and Analysis of Algorithms · Practical/);
  assert.match(unfolded, /DESCRIPTION:24CS2201 · Practical · Periods 3–4\\nFaculty: Sita Lakshmi\\nFrom/);
  // Commas in text are escaped.
  assert.match(unfolded, /LOCATION:Room C-301\\, Block 2/);
  assert.match(unfolded, /DTSTAMP:20261130T060000Z/);
});

test('ics: event ids stay put across refreshes and differ between accounts', () => {
  const base = { timetable: TIMETABLE, titles: {}, from: '2026-11-30', until: '2027-01-30', name: 'x' };
  const uids = (seed: string, now: string) =>
    timetableIcs({ ...base, seed, now: new Date(now) }).ics.match(/UID:[^\r]+/g)?.join();
  assert.equal(uids('a', '2026-11-30T00:00:00Z'), uids('a', '2026-12-09T00:00:00Z'));
  assert.notEqual(uids('a', '2026-11-30T00:00:00Z'), uids('b', '2026-11-30T00:00:00Z'));
});

test('ics: a series whose first day falls after the end is left out', () => {
  // From Tuesday 1 Dec to Tuesday 1 Dec: neither Monday nor Wednesday comes.
  const { events } = timetableIcs({ timetable: TIMETABLE, titles: {}, from: '2026-12-01', until: '2026-12-01', name: 'x', seed: 's' });
  assert.equal(events, 0);
});

test('ics: long names fold without splitting a character', () => {
  const title = 'Ünïcödé '.repeat(20);
  const { ics } = timetableIcs({ timetable: TIMETABLE, titles: { '24CS2202': title }, from: '2026-11-30', until: '2026-12-30', name: 'x', seed: 's' });
  const unfolded = ics.replace(/\r\n /g, '');
  assert.ok(unfolded.includes(`SUMMARY:${title} · Tutorial`));
});

test('days: India today, real dates, feed span and the file default', () => {
  assert.equal(istToday(new Date('2026-11-30T19:00:00Z')), '2026-12-01'); // 00:30 in India
  assert.equal(istToday(new Date('2026-11-30T18:00:00Z')), '2026-11-30');
  assert.ok(isDay('2026-02-28') && !isDay('2026-02-30') && !isDay('2026-13-01') && !isDay('30-11-2026'));
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  // From the term's first recorded class; to the last instruction day when it is ahead.
  assert.deepEqual(feedSpan({ today: '2026-11-30', classDates: ['2026-11-20', '2026-11-03', 'x'], lastInstructionDay: '2027-04-10' }), {
    from: '2026-11-03',
    until: '2027-04-10',
  });
  // A past last instruction day (last term's) is ignored: ten weeks from today.
  assert.deepEqual(feedSpan({ today: '2026-11-30', lastInstructionDay: '2026-04-10' }), { from: '2026-11-30', until: '2027-02-08' });
  assert.equal(defaultUntil('2026-11-30', null), '2027-03-22');
  assert.equal(defaultUntil('2026-11-30', '2027-04-10'), '2027-04-10');
});

const C = (year: string, ay: string, sem: string, code: string, ltps: string, faculty: string): CourseClass => ({
  studyYear: year,
  academicYear: ay,
  semester: sem,
  code,
  title: '',
  ltps,
  section: 'S-12',
  faculty,
});

test('faculty: the synced term first, else the newest term with the course, name-cased', () => {
  const classes = [
    C('2', '2026-2027', 'Even Sem', '24CS2201', 'L', 'RAVI  KUMAR'),
    C('2', '2026-2027', 'Even Sem', '24CS2201', 'T', 'Ravi Kumar'),
    C('2', '2026-2027', 'Even Sem', '24CS2201', 'P', 'Sita Lakshmi'),
    C('2', '2026-2027', 'Even Sem', '24CS2201', 'P', 'Anil Varma'),
    // A repeat of the course in an earlier term: not the one shown.
    C('1', '2025-2026', 'Odd Sem', '24CS2201', 'L', 'Old Teacher'),
    // Only listed in older terms: the newest of them wins.
    C('1', '2025-2026', 'Odd Sem', '24MT1001', 'L', 'Suresh Naidu'),
    C('1', '2025-2026', 'Even Sem', '24MT1001', 'L', 'Padma Devi'),
    C('1', '2025-2026', 'Even Sem', '24MT1001', 'X', 'Nobody'),
    C('1', '2025-2026', 'Even Sem', '24MT1002', 'L', '  '),
  ];
  const map = facultyOf(classes, { yearLabel: '2026-2027', semester: 'Even Sem' }, [
    { day: 'Tue', periods: [{ ...P(1, '24CS2203', 'L'), faculty: 'Dr. Iyer' }, { ...P(2, '24CS2201', 'L'), faculty: 'Someone Else' }] },
  ]);
  assert.deepEqual(map['24CS2201'], { L: 'Ravi Kumar', T: 'Ravi Kumar', P: 'Sita Lakshmi, Anil Varma' });
  assert.deepEqual(map['24MT1001'], { L: 'Padma Devi' });
  assert.equal(map['24MT1002'], undefined);
  // The timetable only fills gaps.
  assert.deepEqual(map['24CS2203'], { L: 'Dr. Iyer' });
  assert.equal(courseFaculty(map, '24CS2201'), 'Ravi Kumar, Sita Lakshmi, Anil Varma');
  assert.deepEqual(facultyOf(null), {});
});

test('ics: saved holidays are left out of each series; a changed room is the LOCATION of every class in it', () => {
  const { ics, events } = timetableIcs({
    timetable: TIMETABLE,
    titles: {},
    from: '2026-11-30',
    until: '2026-12-31',
    name: 'KL timetable (Attenly)',
    seed: 'g|9900000001',
    now: new Date('2026-11-30T06:00:00Z'),
    holidays: [{ id: 'h', from: '2026-12-07', to: '2026-12-09', name: 'Break' }],
    roomChanges: [{ current: 'c-301, block 2', updated: 'C-999' }],
  });
  assert.equal(events, 3);
  const unfolded = ics.replace(/\r\n /g, '');
  // Mon 7 Dec and Wed 9 Dec are holidays.
  assert.match(unfolded, /EXDATE;TZID=Asia\/Kolkata:20261207T081000\r\n/);
  assert.match(unfolded, /EXDATE;TZID=Asia\/Kolkata:20261207T100000\r\n/);
  assert.match(unfolded, /EXDATE;TZID=Asia\/Kolkata:20261209T090000\r\n/);
  // The Wednesday class (C-301, Block 2) is now in C-999, the whole series; the Monday ones are untouched.
  assert.match(unfolded, /LOCATION:Room C-999\r\n/);
  assert.doesNotMatch(unfolded, /LOCATION:Room C-301/);
  assert.match(unfolded, /LOCATION:Room Lab-4/);
  assert.doesNotMatch(unfolded, /RECURRENCE-ID/, 'no per-day overrides');
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, `folded: ${line}`);
});

test('course facts: the synced term’s sections, and credits from the site, then results, then weekly hours', () => {
  const at = (ltps: string, section: string, over = {}) => ({ ...C('2', '2026-2027', 'Even Sem', '25CS2205E', ltps, ''), section, ...over });
  const classes = [at('S', 'S-7-B'), at('L', 'S-7'), at('L', 'S-7'), at('L', 'S-1', { academicYear: '2025-2026' })];
  const term = { yearLabel: '2026-2027', semester: 'Even Sem' };
  const timetable = [{ day: 'Tue', periods: [P(1, '25CS2205E', 'L'), P(2, '25CS2205E', 'L'), P(3, '25CS2205E', 'P')] }];
  const results = [{ courseCode: '25CS2205E', credits: 3 }];
  const site = courseFacts('25CS2205E', { classes, term, timetable, results, credits: { '25CS2205E': 4 } });
  // A class with no teacher yet still has its section.
  assert.deepEqual(site, { sections: [{ k: 'L', section: 'S-7' }, { k: 'S', section: 'S-7-B' }], credits: 4, approx: false });
  assert.deepEqual(courseFacts('25CS2205E', { classes, term, timetable, results }).credits, 3);
  const worked = courseFacts('25CS2205E', { timetable, results: [{ courseCode: '25CS2205E', credits: 0 }] });
  assert.deepEqual(worked, { sections: [], credits: 2.5, approx: true });
  assert.deepEqual(courseFacts('X', {}), { sections: [], credits: null, approx: false });
});
