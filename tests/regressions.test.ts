/**
 * One test per bug fixed in the December audit, for the pure parts: the planner, the
 * maths, the calendar file, the parsers and the snapshot merge.
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBunkDays, type BunkDayInput } from '../lib/bunk';
import { DEFAULT_WEIGHTS, simpleAttendance, type SubjectAttendance } from '../lib/math';
import { roundGpa } from '../lib/gpa';
import { minutesOf, skipCall } from '../lib/insights';
import { calendarClasses, feedSpan, timetableIcs } from '../lib/ics';
import { isAttendanceAnswer, parseAttendance, parseTimetable, type TimetablePeriod } from '../lib/erp/parsers';
import { keepFailed } from '../lib/local-snapshot';
import { scanResponse } from '../lib/erp/serve';
import { scriptableWidget } from '../lib/scriptable';
import type { ClientSnapshot } from '../lib/db/snapshots';

const L = (code: string, conducted: number, attended: number): SubjectAttendance => ({
  code,
  title: code,
  components: { L: { conducted, attended }, T: { conducted: 0, attended: 0 }, P: { conducted: 0, attended: 0 }, S: { conducted: 0, attended: 0 } },
});
const lectures = (key: string, ...codes: string[]): BunkDayInput => ({ key, periods: codes.map((code) => ({ code, type: 'L' as const })) });
const plan = (subjects: SubjectAttendance[], days: BunkDayInput[], target = 85) =>
  planBunkDays({ subjects, weights: DEFAULT_WEIGHTS, tcbrOf: () => undefined, target, days });

test('bunk days: finds the larger set the one-at-a-time pick misses', () => {
  // A schedule where the greedy pass stops at 3 days and 4 fit (found by brute force).
  const subjects = [L('C0', 31, 28), L('C1', 35, 30), L('C2', 12, 11), L('C3', 39, 35)];
  const days = [
    lectures('2026-12-10', 'C0', 'C1'),
    lectures('2026-12-11', 'C0', 'C2', 'C2'),
    lectures('2026-12-12', 'C0', 'C2', 'C3'),
    lectures('2026-12-13', 'C0', 'C3', 'C3'),
    lectures('2026-12-14', 'C2'),
    lectures('2026-12-15', 'C0', 'C1', 'C2', 'C3'),
    lectures('2026-12-16', 'C0', 'C0', 'C1', 'C2'),
    lectures('2026-12-17', 'C0', 'C2', 'C3', 'C3'),
    lectures('2026-12-18', 'C0', 'C0'),
    lectures('2026-12-19', 'C0', 'C0', 'C1', 'C1', 'C2', 'C3'),
  ];
  const r = plan(subjects, days);
  assert.equal(r.skip.length, 4);
  for (const s of subjects) assert.ok((r.final[s.code] ?? 0) >= 85, `${s.code} ends at ${r.final[s.code]}`);
});

test('bunk days: a course the attendance page doesn’t have yet still has to finish at the target', () => {
  // NEW has no class recorded; three lectures of it are left. Skipping one ends it at 67%.
  const r = plan([L('OK', 20, 20)], [lectures('2026-12-14', 'OK', 'NEW'), lectures('2026-12-15', 'NEW'), lectures('2026-12-16', 'NEW')]);
  assert.deepEqual(r.skip, []);
  assert.equal(r.best.NEW, 100);
  assert.deepEqual(r.tightest.sort(), ['NEW']);
});

test('up next: missing one lecture is judged with the course’s other lecture that day attended', () => {
  const settings = { target: 85, weights: DEFAULT_WEIGHTS, tcbr: { enabled: false, perCourse: {} } };
  const s = L('X', 24, 21);
  assert.equal(skipCall(s, settings, 'L').after, 84, 'alone: 21 of 25');
  const call = skipCall(s, settings, 'L', { L: 1 });
  assert.equal(call.after, 85, '22 of 26 rounds up to 85');
  assert.equal(call.skippable, true);
});

test('times: a stored 24-hour morning time stays in the morning; the ERP’s 12-hour afternoons still read as afternoons', () => {
  assert.equal(minutesOf('06:30'), 6 * 60 + 30);
  assert.equal(minutesOf('6:30'), 18 * 60 + 30);
  assert.equal(minutesOf('01:00'), 60);
  assert.equal(minutesOf('1:00'), 13 * 60);
  assert.equal(minutesOf('13:20'), 13 * 60 + 20);
  assert.equal(minutesOf('25:00'), null);
});

test('calculator: a far but reachable target is a number, not infinity', () => {
  const r = simpleAttendance(0, 102, 100)!;
  assert.equal(r.needed, 10099);
  assert.equal(simpleAttendance(100, 100, 100)!.spare, 1, '100 of 101 still rounds up to 100');
});

test('gpa: a printed grade point with decimals is kept', () => {
  assert.equal(roundGpa(8.1, 1), 8.1);
  assert.equal(roundGpa(8.1 * 3 + 9 * 1.5, 4.5), 8.4);
  assert.equal(roundGpa(32.5, 4), 8.13);
});

const P = (n: number, code: string, start: string, end: string, type: TimetablePeriod['type'] = 'L'): TimetablePeriod => ({
  period: `P${n}`,
  start,
  end,
  subjectCode: code,
  subjectTitle: '',
  room: 'R1',
  faculty: '',
  type,
});

test('calendar: a break between two periods splits the event; an untimed period never swallows a timed one', () => {
  const { classes, untimed } = calendarClasses([
    { day: 'Mon', periods: [P(2, 'A', '09:00', '09:50'), P(3, 'A', '10:00', '10:50'), P(5, 'B', '11:50', '12:40'), P(6, 'B', '', '')] },
  ]);
  assert.deepEqual(
    classes.map((c) => [c.code, c.from, c.to, c.start, c.end]),
    [
      ['A', 2, 2, 540, 590],
      ['A', 3, 3, 600, 650],
      ['B', 5, 5, 710, 760],
    ],
  );
  assert.equal(untimed, 1);
});

test('calendar feed: a trimester already over ends there; past weeks are the recorded classes', () => {
  // The estimate is behind (teaching over): no weeks added after it.
  assert.deepEqual(feedSpan({ today: '2027-02-10', classDates: ['2026-11-02', '2027-01-30'], lastInstructionDay: '2027-01-30' }), {
    from: '2026-11-02',
    until: '2027-01-30',
  });
  // Last term's day (before this term's first class) still doesn't count.
  assert.equal(feedSpan({ today: '2026-11-30', classDates: ['2026-11-20'], lastInstructionDay: '2026-04-10' }).until, '2027-02-08');
  // Today's timetable has A on Monday P1; the register says the Monday before had B in P1.
  const { ics } = timetableIcs({
    timetable: [{ day: 'Mon', periods: [P(1, 'A', '08:10', '09:00')] }],
    titles: {},
    from: '2026-11-23',
    seriesFrom: '2026-11-30',
    until: '2026-12-14',
    past: [{ date: '2026-11-23', code: 'B', period: '1', component: 'L' }],
    name: 'x',
    seed: 's',
    now: new Date('2026-11-30T00:00:00Z'),
  });
  assert.match(ics, /DTSTART;TZID=Asia\/Kolkata:20261123T081000\r\nDTEND;TZID=Asia\/Kolkata:20261123T090000\r\nSUMMARY:B · Lecture/);
  assert.match(ics, /DTSTART;TZID=Asia\/Kolkata:20261130T081000[\s\S]*RRULE:FREQ=WEEKLY/);
  assert.doesNotMatch(ics, /20261123T081000\r\nDTEND[^\n]*\r\nRRULE/);
});

test('attendance: "Total Lecture Attended" before "Total Lecture Conducted" isn’t read as both', () => {
  const html = `<table><thead><tr><th>Course Code</th><th>Course Title</th><th>Total Lecture Attended</th><th>Total Lecture Conducted</th></tr></thead>
    <tbody><tr><td>22CS1</td><td>Algorithms</td><td>8</td><td>10</td></tr></tbody></table>`;
  assert.deepEqual(parseAttendance(html)[0].components.L, { conducted: 10, attended: 8 });
});

test('attendance: a maintenance page is not an answer; Yii’s empty grid is', () => {
  assert.equal(isAttendanceAnswer('<html><body><h1>Under maintenance</h1></body></html>'), false);
  assert.equal(isAttendanceAnswer('<table class="table"><tbody><tr><td><div class="empty">No results found.</div></td></tr></tbody></table>'), true);
});

test('timetable: one teaching day is a timetable; a merged lab covers both its periods', () => {
  const one = `<table><tr><th>Day</th><th>P1</th><th>P2</th></tr><tr><td>Monday</td><td>25CS1302E-L - S-9 -RoomNo-H-003</td><td>-</td></tr></table>`;
  const days = parseTimetable(one);
  assert.equal(days.length, 1);
  assert.equal(days[0].periods[0].subjectCode, '25CS1302E');
  const merged = `<table><tr><th>Day</th><th>P1</th><th>P2</th><th>P3</th></tr>
    <tr><td>Monday</td><td colspan="2">25CS1302E-P - S-9 -RoomNo-LAB-1</td><td>25MA1001E-L - S-9 -RoomNo-H-003</td></tr>
    <tr><td>Tuesday</td><td>25MA1001E-L - S-9 -RoomNo-H-003</td><td>-</td><td>-</td></tr></table>`;
  const mon = parseTimetable(merged).find((d) => d.day === 'Mon')!;
  assert.deepEqual(mon.periods.map((p) => [p.period, p.subjectCode, p.type]), [
    ['P1', '25CS1302E', 'P'],
    ['P2', '25CS1302E', 'P'],
    ['P3', '25MA1001E', 'L'],
  ]);
});

test('no-Google snapshot: an empty History from before doesn’t win over registers this pull read', () => {
  const base = {
    universityId: 'U1',
    term: { academicyear: '30', semesterid: '1', semester: 'Odd Sem' },
    syncedAt: '2026-12-01T00:00:00Z',
    attendance: [],
    timetable: [],
    internals: [],
    results: [],
    cgpaRows: [],
    cgpa: null,
    sgpaTerms: [],
    feeOrders: [],
    classes: [],
    termOptions: null,
    issues: {},
    attendanceSyncedAt: null,
    program: null,
  } as unknown as ClientSnapshot;
  const rec = { date: '2026-12-02', code: 'A', period: '1', component: 'L', present: true };
  const next = { ...base, syncedAt: '2026-12-02T00:00:00Z', classes: [rec] } as ClientSnapshot;
  assert.deepEqual(keepFailed(base, next, ['registers']).classes, [rec]);
  const older = { ...base, classes: [rec, { ...rec, period: '2' }] } as ClientSnapshot;
  assert.equal(keepFailed(older, next, ['registers']).classes.length, 2, 'a complete older copy still wins over a partial one');
});

test('booklet scans: the PDF signature split across chunks still passes', async () => {
  const chunks = [new Uint8Array([0x25, 0x50]), new Uint8Array([0x44, 0x46, 0x2d, 0x31])];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(x);
      c.close();
    },
  });
  const res = await scanResponse({ body, length: null }, { courseCode: 'CS1', exam: 'Mid 1', academicYear: '30', semester: '1' });
  assert.equal(res.status, 200);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
});

test('scriptable: each account’s widget keeps its own fallback file', () => {
  const a = scriptableWidget([], 85, null, 'https://x', 'https://x/w?t=1', '2500000001');
  const b = scriptableWidget([], 85, null, 'https://x', 'https://x/w?t=2', '2500000002');
  const file = (s: string) => /joinPath\(fm\.documentsDirectory\(\), "([^"]+)"\)/.exec(s)?.[1];
  assert.ok(file(a) && file(b) && file(a) !== file(b));
  assert.ok(!file(a)!.includes('2500000001'));
});

test('booklet scans: a gzipped ERP answer doesn’t pass its compressed Content-Length on', async () => {
  const { createServer } = await import('node:http');
  const { gzipSync } = await import('node:zlib');
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(4000, 0x20)]);
  const gz = gzipSync(pdf);
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip', 'Content-Length': String(gz.length) });
    res.end(gz);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  // The client reads ERP_BASE when it loads: point it at this server first.
  const before = process.env.ERP_BASE;
  process.env.ERP_BASE = `http://127.0.0.1:${port}`;
  try {
    const { erpStream, ERP_BASE } = await import('../lib/erp/client');
    assert.equal(ERP_BASE, `http://127.0.0.1:${port}`, 'the ERP client loaded before this test could point it here');
    const scan = await erpStream({ jar: { a: '1' }, csrf: 'x', exp: Date.now() + 60_000 }, '/scan.pdf');
    assert.notEqual(scan.length, gz.length);
    const res = await scanResponse(scan, { courseCode: 'CS1', exam: 'Mid 1', academicYear: '30', semester: '1' });
    assert.equal(Buffer.from(await res.arrayBuffer()).length, pdf.length);
  } finally {
    if (before === undefined) delete process.env.ERP_BASE;
    else process.env.ERP_BASE = before;
    server.close();
  }
});

test('holidays: two entries never keep the same id (deleting one would delete both)', async () => {
  const { cleanHolidays } = await import('../lib/prefs');
  const list = cleanHolidays([
    { id: 'same', from: '2026-12-24', to: '2026-12-25', name: 'Christmas' },
    { id: 'same', from: '2027-01-14', to: '2027-01-15', name: 'Sankranti' },
  ]);
  assert.equal(list.length, 2);
  assert.notEqual(list[0].id, list[1].id);
  assert.equal(list[0].id, 'same');
});

test('widget: while it is paused, installed ones are answered without courses, so they keep their last copy', async () => {
  const { WIDGET_PAUSED } = await import('../lib/paused');
  if (!WIDGET_PAUSED) return;
  const { GET } = await import('../app/api/widget/route');
  const res = await GET(new Request('http://x/api/widget?t=anything'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { paused: true });
  assert.match(res.headers.get('cache-control') ?? '', /s-maxage=86400/);
});

test('widget: settings missing or malformed become usable ones, never a crash', async () => {
  const { cleanWidgetSettings } = await import('../lib/widget-token');
  const { summarize } = await import('../lib/insights');
  const s = cleanWidgetSettings({ target: '80', weights: { L: 'x', P: 50 }, tcbr: null, courseTargets: { C1: 300, C2: 'no' } });
  assert.equal(s.target, 80);
  assert.deepEqual(s.weights, { ...DEFAULT_WEIGHTS, P: 50 });
  assert.deepEqual(s.tcbr, { enabled: false, perCourse: {} });
  assert.deepEqual(s.courseTargets, { C1: 100 });
  assert.equal(summarize(L('C1', 10, 9), cleanWidgetSettings(undefined)).pct, 90);
});

test('"yesterday" is the calendar day before, not anything in the last 48 hours', async () => {
  const { ago } = await import('../lib/time');
  const at = (day: number, h: number) => new Date(2026, 11, day, h, 0).toISOString();
  const wed9 = new Date(2026, 11, 23, 9, 0).getTime();
  assert.equal(ago(at(22, 20), wed9), '13 h ago');
  assert.match(ago(at(22, 8), wed9), /^yesterday 8:00/, 'Tuesday morning');
  assert.doesNotMatch(ago(at(21, 22), wed9), /yesterday/, 'Monday 10 pm is 35 hours back, and two days ago');
});

test('faculty: an initial in a shouted name stays a capital, the letter A too', async () => {
  const { personName } = await import('../lib/faculty');
  assert.equal(personName('LAKSHMI  KARTHEK A'), 'Lakshmi Karthek A');
  assert.equal(personName('DR.K.V.D.KIRAN'), 'Dr.K.V.D.Kiran');
  assert.equal(personName('Dr. Rao of Physics'), 'Dr. Rao of Physics', 'mixed case is left as written');
});

test('preferences: a pasted tab or line break is a space, not two words run together', async () => {
  const { cleanHolidays } = await import('../lib/prefs');
  const [h] = cleanHolidays([{ from: '2026-12-25', to: '2026-12-25', name: 'Winter\tBreak\nat home' }]);
  assert.equal(h.name, 'Winter Break at home');
});

test('installed app: its scope holds the address it starts at', async () => {
  // A scope that doesn't is ignored, and the app then claims every page of the domain.
  const { default: manifest } = await import('../app/manifest');
  const m = manifest();
  assert.ok(m.start_url!.startsWith(m.scope!), `${m.start_url} is inside ${m.scope}`);
});

test('calendar file without Google: a missing day or period in the posted timetable is skipped, not a crash', async () => {
  const { POST } = await import('../app/api/calendar/route');
  const period = { period: 'P1', start: '09:00', end: '09:50', subjectCode: 'CS1', room: 'C-301', type: 'L' };
  const data = { timetable: [null, { day: 'Mon', periods: [null, period] }], titles: { CS1: 'Networks' }, from: '2026-12-07', until: '2026-12-31' };
  const res = await POST(new Request('http://localhost/attenly/api/calendar', { method: 'POST', body: new URLSearchParams({ data: JSON.stringify(data) }) }));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /SUMMARY:Networks/);
});
